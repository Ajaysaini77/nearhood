"""Live vendor GPS session and nearby discovery endpoints."""

from math import atan2, cos, isfinite, radians, sin, sqrt
from collections.abc import Callable
from typing import Optional, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.routes.auth import current_user
from catalog import compute_discount, product_image_map
from database import get_db
from redis_live_store import (
    LiveStoreUnavailable,
    get_vendor_live,
    list_live_vendors,
    set_vendor_live,
    stop_vendor_live,
)
from models import Category, Product, User, VendorInventory, VendorProfile, VendorRating


router = APIRouter(tags=["live"])
T = TypeVar("T")


def _store_call(operation: Callable[[], T]) -> T:
    try:
        return operation()
    except LiveStoreUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


class LivePingPayload(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    accuracy_meters: float = Field(ge=0)


class VendorRatingPayload(BaseModel):
    rating: int = Field(ge=1, le=5)


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    d_lat = radians(lat2 - lat1)
    d_lng = radians(lng2 - lng1)
    a = sin(d_lat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(d_lng / 2) ** 2
    return 6371.0 * 2.0 * atan2(sqrt(a), sqrt(1.0 - a))


def is_acceptable_live_session(session: dict) -> bool:
    if session.get("location_source", "gps") == "shop_pin":
        return True
    accuracy = session.get("accuracy_meters")
    return isinstance(accuracy, (int, float)) and isfinite(accuracy) and accuracy >= 0


def _require_vendor_profile(db: Session, user: User) -> VendorProfile:
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="This feature is available to vendor accounts.")
    profile = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    if not profile:
        raise HTTPException(status_code=409, detail="Complete your vendor profile before going live.")
    return profile


@router.post("/api/vendor/live")
def go_live(
    payload: LivePingPayload,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    profile = _require_vendor_profile(db, user)
    session = _store_call(
        lambda: set_vendor_live(
            vendor_id=profile.id,
            lat=payload.lat,
            lng=payload.lng,
            business_name=profile.business_name,
            category=profile.category,
            city=profile.city,
            accuracy_meters=payload.accuracy_meters,
            location_source="gps",
        )
    )
    return {"live": True, "session": session}


@router.post("/api/vendor/live/shop-pin")
def go_live_at_shop_pin(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    profile = _require_vendor_profile(db, user)
    if profile.latitude is None or profile.longitude is None:
        raise HTTPException(status_code=409, detail="Choose and save your shop pin before using this option.")
    session = _store_call(
        lambda: set_vendor_live(
            vendor_id=profile.id,
            lat=profile.latitude,
            lng=profile.longitude,
            business_name=profile.business_name,
            category=profile.category,
            city=profile.city,
            accuracy_meters=None,
            location_source="shop_pin",
        )
    )
    return {"live": True, "session": session}


@router.delete("/api/vendor/live")
def stop_live(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    profile = _require_vendor_profile(db, user)
    _store_call(lambda: stop_vendor_live(profile.id))
    return {"live": False}


@router.get("/api/vendor/live/status")
def live_status(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    profile = _require_vendor_profile(db, user)
    session = _store_call(lambda: get_vendor_live(profile.id))
    return {"live": session is not None, "session": session}


@router.get("/api/live/vendors")
def get_live_vendors(
    lat: Optional[float] = Query(default=None, ge=-90, le=90),
    lng: Optional[float] = Query(default=None, ge=-180, le=180),
    radius_km: Optional[float] = Query(default=None, ge=0.5, le=100),
    city: Optional[str] = Query(default=None, min_length=1, max_length=80),
    db: Session = Depends(get_db),
):
    if (lat is None) != (lng is None):
        raise HTTPException(status_code=422, detail="Latitude and longitude must be provided together.")
    if radius_km is not None and lat is None:
        raise HTTPException(status_code=422, detail="A location is required when filtering by radius.")

    sessions = _store_call(list_live_vendors)
    if not sessions:
        return {"items": [], "count": 0}

    vendor_ids = [s["vendor_id"] for s in sessions]
    profiles = {
        p.id: p
        for p in db.query(VendorProfile).filter(VendorProfile.id.in_(vendor_ids)).all()
    }
    rating_rows = db.query(
        VendorRating.vendor_id,
        func.avg(VendorRating.rating),
        func.count(VendorRating.id),
    ).filter(VendorRating.vendor_id.in_(vendor_ids)).group_by(VendorRating.vendor_id).all()
    ratings = {
        vendor_id: {"average": round(float(average), 1), "count": count}
        for vendor_id, average, count in rating_rows
    }
    inv_rows = (
        db.query(VendorInventory, Product, Category)
        .join(Product, VendorInventory.product_id == Product.id)
        .join(Category, Product.category_id == Category.id)
        .filter(VendorInventory.vendor_id.in_(vendor_ids))
        .filter(VendorInventory.is_available.is_(True), VendorInventory.stock_quantity > 0)
        .order_by(VendorInventory.is_available.desc(), VendorInventory.selling_price.asc())
        .all()
    )
    images = product_image_map(db, [prod.id for _, prod, _ in inv_rows])
    products_by_vendor: dict[int, list[dict]] = {vid: [] for vid in vendor_ids}
    for inv, prod, cat in inv_rows:
        mrp = float(inv.mrp)
        selling_price = float(inv.selling_price)
        products_by_vendor[inv.vendor_id].append({
            "inventoryId": inv.id,
            "productId": prod.id,
            "name": prod.name,
            "brand": prod.brand,
            "unit": prod.unit,
            "category": cat.name,
            "mrp": mrp,
            "sellingPrice": selling_price,
            "discountPercent": compute_discount(mrp, selling_price),
            "stockQuantity": inv.stock_quantity,
            "inStock": inv.is_available and inv.stock_quantity > 0,
            "deliveryEtaMins": inv.delivery_eta_mins,
            "imageUrl": images.get(prod.id),
        })

    items = []
    for s in sessions:
        vid = s["vendor_id"]
        if not is_acceptable_live_session(s):
            continue
        location_source = s.get("location_source", "gps")
        accuracy = s.get("accuracy_meters")
        profile = profiles.get(vid)
        if not profile or not profile.setup_complete:
            continue
        vendor_city = profile.city
        if city and vendor_city.strip().casefold() != city.strip().casefold():
            continue
        dist = None
        if lat is not None and lng is not None:
            dist = round(haversine_km(lat, lng, s["lat"], s["lng"]), 2)
            if radius_km is not None and dist > radius_km:
                continue
        items.append({
            "vendorId": vid,
            "businessName": profile.business_name,
            "category": profile.category,
            "description": profile.description,
            "city": vendor_city,
            "lat": s["lat"],
            "lng": s["lng"],
            "accuracyMeters": accuracy,
            "locationSource": location_source,
            "distanceKm": dist,
            "ttlSeconds": s["ttl_seconds"],
            "store": s["store"],
            "ratingAverage": ratings.get(vid, {}).get("average", 0),
            "ratingCount": ratings.get(vid, {}).get("count", 0),
            "products": products_by_vendor.get(vid, []),
        })

    if lat is not None and lng is not None:
        items.sort(key=lambda x: (x["distanceKm"] if x["distanceKm"] is not None else 999999))
    return {"items": items, "count": len(items)}


@router.post("/api/vendor/{vendor_id}/rating")
def rate_vendor(
    vendor_id: int,
    payload: VendorRatingPayload,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if user.role != "member":
        raise HTTPException(status_code=403, detail="Only buyer accounts can rate vendors.")
    if not db.query(VendorProfile.id).filter(VendorProfile.id == vendor_id).first():
        raise HTTPException(status_code=404, detail="Vendor profile not found.")
    if not _store_call(lambda: get_vendor_live(vendor_id)):
        raise HTTPException(status_code=409, detail="You can rate a vendor while they are live.")

    rating = db.query(VendorRating).filter(
        VendorRating.vendor_id == vendor_id,
        VendorRating.user_id == user.id,
    ).first()
    if rating:
        rating.rating = payload.rating
    else:
        db.add(VendorRating(vendor_id=vendor_id, user_id=user.id, rating=payload.rating))
    db.commit()
    average, count = db.query(
        func.avg(VendorRating.rating),
        func.count(VendorRating.id),
    ).filter(VendorRating.vendor_id == vendor_id).one()
    return {
        "ratingAverage": round(float(average), 1),
        "ratingCount": count,
        "yourRating": payload.rating,
    }
