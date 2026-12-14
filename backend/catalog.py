"""Catalog and vendor inventory endpoints."""

import os
import tempfile
from pathlib import Path
from typing import Literal, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.routes.auth import current_user
from database import get_db
from models import Category, Product, ProductImage, User, VendorInventory, VendorProfile


router = APIRouter(prefix="/api/catalog", tags=["catalog"])
_default_upload_dir = (
    Path(tempfile.gettempdir()) / "nearhood-uploads"
    if os.getenv("VERCEL")
    else Path(__file__).parent / "uploads"
)
UPLOAD_DIRECTORY = Path(os.getenv("UPLOAD_DIR") or _default_upload_dir)
PRODUCT_IMAGE_DIRECTORY = UPLOAD_DIRECTORY / "product-images"
MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024


class ProductCreate(BaseModel):
    sku: str = Field(min_length=3, max_length=64)
    category_id: int
    name: str = Field(min_length=2, max_length=140)
    brand: str = Field(default="Local Store", min_length=1, max_length=80)
    description: str = Field(default="", max_length=1200)
    unit: str = Field(default="1 unit", min_length=1, max_length=40)
    tags: str = Field(default="", max_length=250)
    mrp: float = Field(gt=0)
    selling_price: float = Field(gt=0)
    stock_quantity: int = Field(default=1, ge=0, le=100000)
    delivery_eta_mins: int = Field(default=15, ge=5, le=1440)
    image_url: Optional[str] = Field(default=None, max_length=500)


class InventoryCreate(BaseModel):
    product_id: int
    mrp: float = Field(gt=0)
    selling_price: float = Field(gt=0)
    stock_quantity: int = Field(default=1, ge=0, le=100000)
    delivery_eta_mins: int = Field(default=15, ge=5, le=1440)
    image_url: Optional[str] = Field(default=None, max_length=500)


class InventoryUpdate(BaseModel):
    mrp: Optional[float] = Field(default=None, gt=0)
    selling_price: Optional[float] = Field(default=None, gt=0)
    stock_quantity: Optional[int] = Field(default=None, ge=0, le=100000)
    is_available: Optional[bool] = None
    delivery_eta_mins: Optional[int] = Field(default=None, ge=5, le=1440)
    name: Optional[str] = Field(default=None, min_length=2, max_length=140)
    brand: Optional[str] = Field(default=None, min_length=1, max_length=80)
    description: Optional[str] = Field(default=None, max_length=1200)
    unit: Optional[str] = Field(default=None, min_length=1, max_length=40)
    category_id: Optional[int] = None
    image_url: Optional[str] = Field(default=None, max_length=500)


def compute_discount(mrp: float, selling_price: float) -> int:
    if mrp <= 0 or selling_price >= mrp:
        return 0
    return round(((mrp - selling_price) / mrp) * 100)


def product_image_map(db: Session, product_ids: list[int]) -> dict[int, str]:
    if not product_ids:
        return {}
    result: dict[int, str] = {}
    rows = (
        db.query(ProductImage)
        .filter(ProductImage.product_id.in_(product_ids))
        .order_by(ProductImage.display_order.asc(), ProductImage.id.asc())
        .all()
    )
    for img in rows:
        if img.product_id not in result:
            result[img.product_id] = img.image_url
    return result


def save_product_image(content: bytes, directory: Optional[Path] = None) -> str:
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        extension = ".png"
    elif content.startswith(b"\xff\xd8\xff"):
        extension = ".jpg"
    elif content.startswith((b"GIF87a", b"GIF89a")):
        extension = ".gif"
    elif content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        extension = ".webp"
    else:
        raise HTTPException(status_code=415, detail="Choose a PNG, JPEG, GIF, or WebP image.")

    image_directory = directory or PRODUCT_IMAGE_DIRECTORY
    image_directory.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid4().hex}{extension}"
    try:
        with (image_directory / filename).open("xb") as image_file:
            image_file.write(content)
    except OSError as exc:
        raise HTTPException(status_code=500, detail="Could not store the product image.") from exc
    return f"/uploads/product-images/{filename}"


def clone_product_for_vendor(db: Session, product: Product, vendor_id: int) -> Product:
    images = (
        db.query(ProductImage)
        .filter(ProductImage.product_id == product.id)
        .order_by(ProductImage.display_order.asc(), ProductImage.id.asc())
        .all()
    )
    cloned_product = Product(
        sku=f"NH-{vendor_id}-{uuid4().hex[:12].upper()}",
        category_id=product.category_id,
        name=product.name,
        brand=product.brand,
        description=product.description,
        unit=product.unit,
        tags=product.tags,
    )
    db.add(cloned_product)
    db.flush()
    for image in images:
        db.add(ProductImage(
            product_id=cloned_product.id,
            image_url=image.image_url,
            alt_text=image.alt_text,
            display_order=image.display_order,
        ))
    return cloned_product


def serialize_catalog_item(
    product: Product,
    category: Optional[Category],
    inventory: Optional[VendorInventory],
    vendor: Optional[VendorProfile],
    images: list[ProductImage],
) -> dict:
    mrp = float(inventory.mrp) if inventory else None
    selling_price = float(inventory.selling_price) if inventory else None
    discount = compute_discount(mrp, selling_price) if (mrp is not None and selling_price is not None) else 0
    stock_qty = inventory.stock_quantity if inventory else 0
    in_stock = bool(inventory and inventory.is_available and inventory.stock_quantity > 0)
    return {
        "id": product.id,
        "inventoryId": inventory.id if inventory else None,
        "sku": product.sku,
        "name": product.name,
        "brand": product.brand,
        "description": product.description,
        "unit": product.unit,
        "mrp": mrp,
        "sellingPrice": selling_price,
        "discountPercent": discount,
        "stockQuantity": stock_qty,
        "inStock": in_stock,
        "deliveryEtaMins": inventory.delivery_eta_mins if inventory else 15,
        "createdAt": inventory.created_at.isoformat() if inventory else product.created_at.isoformat(),
        "updatedAt": max(inventory.updated_at, product.updated_at).isoformat() if inventory else product.updated_at.isoformat(),
        "imageUrl": images[0].image_url if images else None,
        "images": [
            {"url": img.image_url, "alt": img.alt_text, "order": img.display_order}
            for img in images
        ],
        "tags": [tag.strip() for tag in product.tags.split(",") if tag.strip()],
        "city": vendor.city if vendor else "Meerut",
        "category": None if not category else {
            "id": category.id,
            "name": category.name,
            "slug": category.slug,
        },
        "vendor": None if not vendor else {
            "id": vendor.id,
            "businessName": vendor.business_name,
            "city": vendor.city,
        },
    }


@router.get("/categories")
def list_categories(db: Session = Depends(get_db)):
    rows = (
        db.query(Category, func.count(Product.id))
        .outerjoin(Product, Product.category_id == Category.id)
        .group_by(Category.id)
        .order_by(Category.display_order.asc(), Category.name.asc())
        .all()
    )
    return {
        "items": [
            {
                "id": cat.id,
                "name": cat.name,
                "slug": cat.slug,
                "description": cat.description,
                "icon": cat.icon,
                "productCount": count,
            }
            for cat, count in rows
        ]
    }


@router.get("/catalogue")
def list_catalogue_products(db: Session = Depends(get_db)):
    rows = (
        db.query(Product, Category)
        .join(Category, Product.category_id == Category.id)
        .order_by(Category.display_order.asc(), Category.name.asc(), Product.name.asc())
        .all()
    )
    images = product_image_map(db, [product.id for product, _ in rows])
    return {
        "items": [
            {
                "id": product.id,
                "sku": product.sku,
                "name": product.name,
                "brand": product.brand,
                "description": product.description,
                "unit": product.unit,
                "category": {
                    "id": category.id,
                    "name": category.name,
                    "slug": category.slug,
                },
                "imageUrl": images.get(product.id),
            }
            for product, category in rows
        ],
        "count": len(rows),
    }


@router.get("/products")
def list_products(
    q: Optional[str] = None,
    category: Optional[str] = None,
    city: Optional[str] = None,
    in_stock: bool = False,
    max_price: Optional[float] = Query(default=None, gt=0),
    sort: Literal["newest", "price_asc", "price_desc", "eta"] = "newest",
    db: Session = Depends(get_db),
):
    query = (
        db.query(Product, Category, VendorInventory, VendorProfile)
        .join(Category, Product.category_id == Category.id)
        .join(VendorInventory, VendorInventory.product_id == Product.id)
        .join(VendorProfile, VendorInventory.vendor_id == VendorProfile.id)
    )
    if category:
        query = query.filter(Category.slug == category)
    if city:
        query = query.filter(func.lower(VendorProfile.city) == city.strip().lower())
    if in_stock:
        query = query.filter(VendorInventory.is_available.is_(True), VendorInventory.stock_quantity > 0)
    if max_price is not None:
        query = query.filter(VendorInventory.selling_price <= max_price)
    if q:
        pattern = f"%{q.strip()}%"
        query = query.filter(
            Product.name.ilike(pattern)
            | Product.brand.ilike(pattern)
            | Product.description.ilike(pattern)
            | Product.tags.ilike(pattern)
        )

    order_map = {
        "newest": (Product.id.desc(),),
        "price_asc": (VendorInventory.selling_price.asc(),),
        "price_desc": (VendorInventory.selling_price.desc(),),
        "eta": (VendorInventory.delivery_eta_mins.asc(),),
    }
    rows = query.order_by(*order_map[sort]).all()
    product_ids = [prod.id for prod, _, _, _ in rows]
    images_by_product: dict[int, list[ProductImage]] = {pid: [] for pid in product_ids}
    if product_ids:
        for img in (
            db.query(ProductImage)
            .filter(ProductImage.product_id.in_(product_ids))
            .order_by(ProductImage.display_order.asc(), ProductImage.id.asc())
            .all()
        ):
            images_by_product[img.product_id].append(img)

    items = [
        serialize_catalog_item(prod, cat, inv, vendor, images_by_product.get(prod.id, []))
        for prod, cat, inv, vendor in rows
    ]
    return {"items": items, "count": len(items)}


@router.get("/products/{product_id}")
def get_product(product_id: int, db: Session = Depends(get_db)):
    row = (
        db.query(Product, Category, VendorInventory, VendorProfile)
        .join(Category, Product.category_id == Category.id)
        .join(VendorInventory, VendorInventory.product_id == Product.id)
        .join(VendorProfile, VendorInventory.vendor_id == VendorProfile.id)
        .filter(Product.id == product_id)
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Product not found.")
    prod, cat, inv, vendor = row
    images = (
        db.query(ProductImage)
        .filter(ProductImage.product_id == prod.id)
        .order_by(ProductImage.display_order.asc(), ProductImage.id.asc())
        .all()
    )
    return serialize_catalog_item(prod, cat, inv, vendor, images)


@router.post("/products", status_code=201)
def create_product(
    payload: ProductCreate,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="Only vendor accounts can add catalog products.")
    vendor = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    if not vendor:
        raise HTTPException(status_code=409, detail="Complete your vendor profile before adding products.")
    if payload.selling_price > payload.mrp:
        raise HTTPException(status_code=422, detail="Selling price cannot exceed MRP.")
    category = db.query(Category).filter(Category.id == payload.category_id).first()
    if not category:
        raise HTTPException(status_code=404, detail="Category not found.")
    if db.query(Product).filter(Product.sku == payload.sku.strip()).first():
        raise HTTPException(status_code=409, detail="A product with this SKU already exists.")

    product = Product(
        sku=payload.sku.strip(),
        category_id=category.id,
        name=payload.name.strip(),
        brand=payload.brand.strip(),
        description=payload.description.strip(),
        unit=payload.unit.strip(),
        tags=payload.tags.strip(),
    )
    db.add(product)
    db.flush()

    inventory = VendorInventory(
        vendor_id=vendor.id,
        product_id=product.id,
        mrp=payload.mrp,
        selling_price=payload.selling_price,
        stock_quantity=payload.stock_quantity,
        is_available=payload.stock_quantity > 0,
        delivery_eta_mins=payload.delivery_eta_mins,
    )
    db.add(inventory)

    images: list[ProductImage] = []
    if payload.image_url:
        img = ProductImage(
            product_id=product.id,
            image_url=payload.image_url.strip(),
            alt_text=product.name,
            display_order=0,
        )
        db.add(img)
        images.append(img)

    db.commit()
    db.refresh(product)
    db.refresh(inventory)
    return {
        "message": "Product created.",
        "item": serialize_catalog_item(product, category, inventory, vendor, images),
    }


@router.post("/inventory/images", status_code=201)
async def upload_inventory_image(
    image: UploadFile = File(...),
    user: User = Depends(current_user),
):
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="Only vendor accounts can upload product images.")
    if not image.content_type or not image.content_type.startswith("image/"):
        raise HTTPException(status_code=415, detail="Upload a PNG, JPEG, GIF, or WebP image.")

    try:
        content = await image.read(MAX_PRODUCT_IMAGE_BYTES + 1)
    finally:
        await image.close()
    if not content:
        raise HTTPException(status_code=400, detail="The selected image is empty.")
    if len(content) > MAX_PRODUCT_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Product images must be 5 MB or smaller.")
    return {"image_url": save_product_image(content)}


@router.post("/inventory", status_code=201)
def add_existing_product_to_inventory(
    payload: InventoryCreate,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="Only vendor accounts can manage inventory.")
    vendor = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    if not vendor:
        raise HTTPException(status_code=409, detail="Complete your vendor profile before adding inventory.")
    if payload.selling_price > payload.mrp:
        raise HTTPException(status_code=422, detail="Selling price cannot exceed MRP.")
    product = db.query(Product).filter(Product.id == payload.product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Catalogue product not found.")
    image_url = payload.image_url.strip() if payload.image_url and payload.image_url.strip() else None
    inventory = db.query(VendorInventory).filter(
        VendorInventory.vendor_id == vendor.id,
        VendorInventory.product_id == product.id,
    ).first()
    if image_url:
        product = clone_product_for_vendor(db, product, vendor.id)
        if inventory:
            inventory.product_id = product.id
    category = db.query(Category).filter(Category.id == product.category_id).first()

    if inventory:
        inventory.mrp = payload.mrp
        inventory.selling_price = payload.selling_price
        inventory.stock_quantity = payload.stock_quantity
        inventory.is_available = payload.stock_quantity > 0
        inventory.delivery_eta_mins = payload.delivery_eta_mins
    else:
        inventory = VendorInventory(
            vendor_id=vendor.id,
            product_id=product.id,
            mrp=payload.mrp,
            selling_price=payload.selling_price,
            stock_quantity=payload.stock_quantity,
            is_available=payload.stock_quantity > 0,
            delivery_eta_mins=payload.delivery_eta_mins,
        )
        db.add(inventory)

    if image_url:
        existing_image = db.query(ProductImage).filter(
            ProductImage.product_id == product.id
        ).order_by(ProductImage.display_order.asc(), ProductImage.id.asc()).first()
        if existing_image:
            existing_image.image_url = image_url
            existing_image.alt_text = product.name
        else:
            db.add(ProductImage(
                product_id=product.id,
                image_url=image_url,
                alt_text=product.name,
                display_order=0,
            ))
    db.commit()
    db.refresh(inventory)
    images = (
        db.query(ProductImage)
        .filter(ProductImage.product_id == product.id)
        .order_by(ProductImage.display_order.asc(), ProductImage.id.asc())
        .all()
    )
    return {
        "message": "Inventory saved.",
        "item": serialize_catalog_item(product, category, inventory, vendor, images),
    }


@router.put("/inventory/{inventory_id}")
def update_inventory(
    inventory_id: int,
    payload: InventoryUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="Only vendor accounts can update inventory.")
    vendor = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    inventory = db.query(VendorInventory).filter(VendorInventory.id == inventory_id).first()
    if not inventory:
        raise HTTPException(status_code=404, detail="Inventory item not found.")
    if not vendor or inventory.vendor_id != vendor.id:
        raise HTTPException(status_code=403, detail="You can only update your own inventory.")

    updates = payload.model_dump(exclude_none=True)
    product_fields = {"name", "brand", "description", "unit", "category_id"}
    product_updates = {field: updates.pop(field) for field in product_fields if field in updates}
    image_url = updates.pop("image_url", None)
    if "category_id" in product_updates:
        category = db.query(Category).filter(Category.id == product_updates["category_id"]).first()
        if not category:
            raise HTTPException(status_code=404, detail="Category not found.")

    if product_updates or image_url is not None:
        product = db.query(Product).filter(Product.id == inventory.product_id).first()
        if not product:
            raise HTTPException(status_code=404, detail="Catalogue product not found.")
        linked_inventory_count = db.query(VendorInventory.id).filter(
            VendorInventory.product_id == product.id
        ).count()
        if linked_inventory_count > 1 or product.sku.startswith("NH-PROD-"):
            product = clone_product_for_vendor(db, product, vendor.id)
            inventory.product_id = product.id
        for field, value in product_updates.items():
            setattr(product, field, value.strip() if isinstance(value, str) else value)
        if image_url is not None:
            images = db.query(ProductImage).filter(
                ProductImage.product_id == product.id
            ).order_by(ProductImage.display_order.asc(), ProductImage.id.asc()).all()
            if image_url.strip() and images:
                images[0].image_url = image_url.strip()
                images[0].alt_text = product.name
            elif image_url.strip():
                db.add(ProductImage(
                    product_id=product.id,
                    image_url=image_url.strip(),
                    alt_text=product.name,
                    display_order=0,
                ))
            else:
                for image in images:
                    db.delete(image)

    for field, value in updates.items():
        setattr(inventory, field, value)
    if float(inventory.selling_price) > float(inventory.mrp):
        raise HTTPException(status_code=422, detail="Selling price cannot exceed MRP.")
    if payload.stock_quantity is not None and payload.is_available is None:
        inventory.is_available = inventory.stock_quantity > 0

    db.commit()
    db.refresh(inventory)
    product = db.query(Product).filter(Product.id == inventory.product_id).first()
    category = db.query(Category).filter(Category.id == product.category_id).first() if product else None
    images = (
        db.query(ProductImage)
        .filter(ProductImage.product_id == inventory.product_id)
        .order_by(ProductImage.display_order.asc(), ProductImage.id.asc())
        .all()
    )
    return {
        "message": "Inventory updated.",
        "item": serialize_catalog_item(product, category, inventory, vendor, images),
    }


@router.delete("/inventory/{inventory_id}", status_code=204)
def delete_inventory(
    inventory_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    if user.role != "vendor":
        raise HTTPException(status_code=403, detail="Only vendor accounts can delete inventory.")
    vendor = db.query(VendorProfile).filter(VendorProfile.user_id == user.id).first()
    inventory = db.query(VendorInventory).filter(VendorInventory.id == inventory_id).first()
    if not inventory:
        raise HTTPException(status_code=404, detail="Inventory item not found.")
    if not vendor or inventory.vendor_id != vendor.id:
        raise HTTPException(status_code=403, detail="You can only delete your own inventory.")
    db.delete(inventory)
    db.commit()
