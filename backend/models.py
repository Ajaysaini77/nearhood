from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)

from database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String, unique=True, index=True, nullable=False)
    username = Column(String(24), unique=True, nullable=True)
    display_name = Column(String(60), nullable=True)
    role = Column(String(16), nullable=False, default="member")
    hashed_password = Column(String, nullable=False)
    is_verified = Column(Boolean, default=False, nullable=False)


class VendorProfile(Base):
    __tablename__ = "vendor_profiles"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False)
    business_name = Column(String(80), nullable=False)
    category = Column(String(80), nullable=False, index=True)
    description = Column(Text, nullable=False, default="")
    city = Column(String(80), nullable=False)
    email = Column(String(254), nullable=True)
    setup_complete = Column(Boolean, nullable=False, default=True, server_default="true")
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class VendorRating(Base):
    __tablename__ = "vendor_ratings"
    __table_args__ = (
        UniqueConstraint("vendor_id", "user_id", name="uq_vendor_ratings_vendor_user"),
        CheckConstraint("rating >= 1 AND rating <= 5", name="ck_vendor_ratings_rating_range"),
    )

    id = Column(Integer, primary_key=True, index=True)
    vendor_id = Column(Integer, ForeignKey("vendor_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    rating = Column(Integer, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class Category(Base):
    __tablename__ = "categories"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(80), unique=True, nullable=False)
    slug = Column(String(80), unique=True, index=True, nullable=False)
    description = Column(Text, nullable=False, default="")
    icon = Column(String(60), nullable=False, default="package")
    display_order = Column(Integer, nullable=False, default=0)


class Product(Base):
    __tablename__ = "products"

    id = Column(Integer, primary_key=True, index=True)
    sku = Column(String(64), unique=True, index=True, nullable=False)
    category_id = Column(Integer, ForeignKey("categories.id", ondelete="RESTRICT"), nullable=False, index=True)
    name = Column(String(140), nullable=False, index=True)
    brand = Column(String(80), nullable=False, default="Local Store")
    description = Column(Text, nullable=False, default="")
    unit = Column(String(40), nullable=False, default="1 unit")
    tags = Column(String(250), nullable=False, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class VendorInventory(Base):
    __tablename__ = "vendor_inventory"
    __table_args__ = (
        UniqueConstraint("vendor_id", "product_id", name="uq_vendor_inventory_vendor_product"),
        CheckConstraint("mrp > 0", name="ck_vendor_inventory_mrp_positive"),
        CheckConstraint(
            "selling_price > 0 AND selling_price <= mrp",
            name="ck_vendor_inventory_price_valid",
        ),
        CheckConstraint("stock_quantity >= 0", name="ck_vendor_inventory_stock_nonnegative"),
        CheckConstraint("delivery_eta_mins >= 5", name="ck_vendor_inventory_eta_minimum"),
    )

    id = Column(Integer, primary_key=True, index=True)
    vendor_id = Column(Integer, ForeignKey("vendor_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    product_id = Column(Integer, ForeignKey("products.id", ondelete="CASCADE"), nullable=False, index=True)
    mrp = Column(Numeric(10, 2), nullable=False)
    selling_price = Column(Numeric(10, 2), nullable=False)
    stock_quantity = Column(Integer, nullable=False, default=0)
    is_available = Column(Boolean, nullable=False, default=True)
    delivery_eta_mins = Column(Integer, nullable=False, default=15)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class ProductImage(Base):
    __tablename__ = "product_images"
    __table_args__ = (
        UniqueConstraint("product_id", "image_url", name="uq_product_images_product_url"),
        CheckConstraint("display_order >= 0", name="ck_product_images_display_order_nonnegative"),
    )

    id = Column(Integer, primary_key=True, index=True)
    product_id = Column(Integer, ForeignKey("products.id", ondelete="CASCADE"), nullable=False, index=True)
    image_url = Column(String(500), nullable=False)
    alt_text = Column(String(160), nullable=False, default="")
    display_order = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
