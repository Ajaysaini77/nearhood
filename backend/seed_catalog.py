"""Seed the product categories and master catalogue."""

from sqlalchemy.orm import Session

from models import Category, Product, ProductImage, User, VendorInventory, VendorProfile


SEED_CATEGORIES = [
    {
        "name": "Vegetables & Fruits",
        "slug": "vegetables-fruits",
        "description": "Farm-fresh daily produce and seasonal fruits.",
        "icon": "apple",
        "display_order": 1,
    },
    {
        "name": "Dairy, Bread & Eggs",
        "slug": "dairy-bread-eggs",
        "description": "Milk, paneer, curd, fresh bread, and farm eggs.",
        "icon": "milk",
        "display_order": 2,
    },
    {
        "name": "Snacks & Beverages",
        "slug": "snacks-beverages",
        "description": "Snacks, cold drinks, juices, and tea or coffee.",
        "icon": "coffee",
        "display_order": 3,
    },
    {
        "name": "Atta, Rice & Dal",
        "slug": "atta-rice-dal",
        "description": "Everyday staples, grains, pulses, and cooking oils.",
        "icon": "wheat",
        "display_order": 4,
    },
    {
        "name": "Electronics & Accessories",
        "slug": "electronics-accessories",
        "description": "Chargers, cables, earbuds, power banks, and bulbs.",
        "icon": "cpu",
        "display_order": 5,
    },
    {
        "name": "Home & Cleaning",
        "slug": "home-cleaning",
        "description": "Detergents, dishwash, tissues, and household essentials.",
        "icon": "home",
        "display_order": 6,
    },
]

SEED_PRODUCTS = [
    {
        "sku": "NH-PROD-VEG-001",
        "category": "vegetables-fruits",
        "name": "Fresh tomatoes",
        "brand": "Nearhood Farm Picks",
        "description": "Locally sourced ripe tomatoes, selected for everyday cooking.",
        "unit": "1 kg",
        "tags": "tomato,vegetables,fresh",
        "mrp": 40,
        "selling_price": 32,
        "stock_quantity": 45,
        "image_url": "https://images.unsplash.com/photo-1546094096-0df4bcaaa337",
    },
    {
        "sku": "NH-PROD-VEG-002",
        "category": "vegetables-fruits",
        "name": "Ripe bananas",
        "brand": "Nearhood Farm Picks",
        "description": "A bunch of naturally ripened bananas for snacks and breakfast.",
        "unit": "1 dozen",
        "tags": "banana,fruit,fresh",
        "mrp": 60,
        "selling_price": 48,
        "stock_quantity": 30,
        "image_url": "https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e",
    },
    {
        "sku": "NH-PROD-DAI-001",
        "category": "dairy-bread-eggs",
        "name": "Fresh paneer",
        "brand": "Neighbour Dairy",
        "description": "Soft, locally prepared paneer packed fresh for the day.",
        "unit": "200 g",
        "tags": "paneer,dairy,protein",
        "mrp": 110,
        "selling_price": 99,
        "stock_quantity": 18,
        "image_url": "https://images.unsplash.com/photo-1631452180519-c014fe946bc7",
    },
    {
        "sku": "NH-PROD-DAI-002",
        "category": "dairy-bread-eggs",
        "name": "Whole wheat bread",
        "brand": "Daily Bake",
        "description": "Soft whole wheat sandwich bread baked locally.",
        "unit": "400 g loaf",
        "tags": "bread,bakery,whole wheat",
        "mrp": 50,
        "selling_price": 42,
        "stock_quantity": 22,
        "image_url": "https://images.unsplash.com/photo-1509440159596-0249088772ff",
    },
    {
        "sku": "NH-PROD-SNB-001",
        "category": "snacks-beverages",
        "name": "Roasted masala snacks",
        "brand": "Local Crunch",
        "description": "A crunchy savoury snack mix with a mild house-made masala.",
        "unit": "150 g pack",
        "tags": "snacks,roasted,masala",
        "mrp": 30,
        "selling_price": 25,
        "stock_quantity": 28,
        "image_url": "https://images.unsplash.com/photo-1599490659213-e2b9527bd087",
    },
    {
        "sku": "NH-PROD-SNB-002",
        "category": "snacks-beverages",
        "name": "Lemon iced tea",
        "brand": "Corner Refreshments",
        "description": "A chilled lemon tea prepared by a neighbourhood vendor.",
        "unit": "300 ml bottle",
        "tags": "beverage,tea,lemon",
        "mrp": 55,
        "selling_price": 45,
        "stock_quantity": 16,
        "image_url": "https://images.unsplash.com/photo-1556679343-c7306c1976bc",
    },
    {
        "sku": "NH-PROD-STA-001",
        "category": "atta-rice-dal",
        "name": "Masoor dal",
        "brand": "Neighbour Staples",
        "description": "Cleaned red lentils suitable for everyday meals.",
        "unit": "1 kg",
        "tags": "dal,lentils,staples",
        "mrp": 120,
        "selling_price": 108,
        "stock_quantity": 34,
        "image_url": "https://images.unsplash.com/photo-1515543904379-3d757afe72e4",
    },
    {
        "sku": "NH-PROD-ELE-001",
        "category": "electronics-accessories",
        "name": "USB-C charging cable",
        "brand": "Local Tech Desk",
        "description": "A durable one-metre USB-C charging cable from a local shop.",
        "unit": "1 metre",
        "tags": "electronics,charging,cable",
        "mrp": 249,
        "selling_price": 199,
        "stock_quantity": 12,
        "image_url": "https://images.unsplash.com/photo-1583863788434-e58a36330cf0",
    },
    {
        "sku": "NH-PROD-HOM-001",
        "category": "home-cleaning",
        "name": "Multi-surface cleaner",
        "brand": "Home Essentials",
        "description": "A locally stocked cleaner for common washable surfaces.",
        "unit": "500 ml bottle",
        "tags": "cleaning,home,surface cleaner",
        "mrp": 95,
        "selling_price": 80,
        "stock_quantity": 20,
        "image_url": "https://images.unsplash.com/photo-1585421514284-efb74c2b69ba",
    },
]


def seed_catalog_if_empty(db: Session) -> None:
    demo_user = db.query(User).filter(
        User.username == "nearhood_warehouse",
        User.email == "warehouse-demo@nearhood.invalid",
    ).first()
    if demo_user:
        demo_vendor = db.query(VendorProfile).filter(VendorProfile.user_id == demo_user.id).first()
        if demo_vendor:
            db.query(VendorInventory).filter(
                VendorInventory.vendor_id == demo_vendor.id,
            ).delete(synchronize_session=False)
            db.delete(demo_vendor)
        db.delete(demo_user)
        db.flush()

    for values in SEED_CATEGORIES:
        if db.query(Category.id).filter(Category.slug == values["slug"]).first() is None:
            db.add(Category(**values))
    db.flush()
    categories = {category.slug: category for category in db.query(Category).all()}

    for values in SEED_PRODUCTS:
        product = db.query(Product).filter(Product.sku == values["sku"]).first()
        if product is None:
            product = Product(
                sku=values["sku"],
                category_id=categories[values["category"]].id,
                name=values["name"],
                brand=values["brand"],
                description=values["description"],
                unit=values["unit"],
                tags=values["tags"],
            )
            db.add(product)
            db.flush()

        if db.query(ProductImage.id).filter(
            ProductImage.product_id == product.id,
            ProductImage.image_url == values["image_url"],
        ).first() is None:
            db.add(
                ProductImage(
                    product_id=product.id,
                    image_url=values["image_url"],
                    alt_text=values["name"],
                    display_order=0,
                )
            )

    db.commit()
