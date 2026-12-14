import os
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.routes.auth import current_user, router as auth_router
from catalog import UPLOAD_DIRECTORY, product_image_map, router as catalog_router
from database import get_db, init_db
from live import router as live_router
from models import Category, Product, User, VendorInventory, VendorProfile
from voice_inventory import router as voice_inventory_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="Nearhood API",
    version="0.1.0",
    description="Local vendor discovery and category-based product inventory.",
    lifespan=lifespan,
)

UPLOAD_DIRECTORY.mkdir(parents=True, exist_ok=True)

DEFAULT_CORS_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
]
configured_cors_origins = [
    origin.strip().rstrip("/")
    for origin in os.getenv("CORS_ORIGINS", "").split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(dict.fromkeys(DEFAULT_CORS_ORIGINS + configured_cors_origins)),
    allow_origin_regex=r"^https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIRECTORY)), name="uploads")
app.include_router(auth_router)
app.include_router(catalog_router)
app.include_router(live_router)
app.include_router(voice_inventory_router)


class VendorProfilePayload(BaseModel):
    business_name: str = Field(min_length=2, max_length=80)
    category: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=800)
    city: str = Field(min_length=2, max_length=80)


class VendorLocationPayload(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


def require_vendor(user: User) -> None:
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="This feature is available to vendor accounts.")


@app.get("/")
def root():
    return {"message": "Nearhood API is running", "docs": "/docs"}


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/vendor/dashboard")
def get_vendor_dashboard(
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    require_vendor(user)
    profile = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    if profile is None:
        return {"profile": None, "items": []}

    rows = (
        db.query(VendorInventory, Product, Category)
        .join(Product, VendorInventory.product_id == Product.id)
        .join(Category, Product.category_id == Category.id)
        .filter(VendorInventory.vendor_id == profile.id)
        .order_by(VendorInventory.updated_at.desc(), VendorInventory.id.desc())
        .all()
    )
    images = product_image_map(db, [product.id for _, product, _ in rows])
    return {
        "profile": {
            "business_name": profile.business_name,
            "category": profile.category,
            "description": profile.description,
            "city": profile.city,
            "email": profile.email,
            "setup_complete": profile.setup_complete,
            "latitude": profile.latitude,
            "longitude": profile.longitude,
        },
        "items": [
            {
                "id": f"saved-{inventory.id}",
                "ownerId": user.id,
                "name": profile.business_name,
                "type": "vendor",
                "category": category.name,
                "city": profile.city,
                "title": product.name,
                "description": product.description,
                "price": f"₹{float(inventory.selling_price):g}",
                "quantity": inventory.stock_quantity,
                "inventoryId": inventory.id,
                "productId": product.id,
                "categoryId": category.id,
                "brand": product.brand,
                "unit": product.unit,
                "mrp": float(inventory.mrp),
                "sellingPrice": float(inventory.selling_price),
                "deliveryEtaMins": inventory.delivery_eta_mins,
                "createdAt": inventory.created_at.isoformat(),
                "updatedAt": max(inventory.updated_at, product.updated_at).isoformat(),
                "distanceKm": None,
                "image": images.get(product.id),
            }
            for inventory, product, category in rows
        ],
    }


@app.put("/api/vendor/location")
def save_vendor_location(
    payload: VendorLocationPayload,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    require_vendor(user)
    profile = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    if profile is None:
        raise HTTPException(status_code=409, detail="Complete your vendor profile before saving a shop pin.")
    profile.latitude = payload.lat
    profile.longitude = payload.lng
    db.commit()
    return {"latitude": profile.latitude, "longitude": profile.longitude}


@app.put("/api/vendor/profile")
def save_vendor_profile(
    payload: VendorProfilePayload,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    require_vendor(user)
    profile = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    if profile is None:
        profile = VendorProfile(
            user_id=user.id,
            email=user.email,
            setup_complete=True,
            **payload.model_dump(),
        )
        db.add(profile)
    else:
        for key, value in payload.model_dump().items():
            setattr(profile, key, value)
        profile.email = user.email
        profile.setup_complete = True
    db.commit()
    db.refresh(profile)
    return {
        "business_name": profile.business_name,
        "category": profile.category,
        "description": profile.description,
        "city": profile.city,
        "email": profile.email,
        "setup_complete": profile.setup_complete,
    }


