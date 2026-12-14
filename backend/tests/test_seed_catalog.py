import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from catalog import (
    InventoryCreate,
    InventoryUpdate,
    add_existing_product_to_inventory,
    list_catalogue_products,
    update_inventory,
)
from database import Base
from models import Category, Product, ProductImage, User, VendorInventory, VendorProfile
from seed_catalog import seed_catalog_if_empty


class SeedCatalogTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(bind=self.engine)
        self.session_factory = sessionmaker(bind=self.engine)
        self.db = self.session_factory()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_seed_creates_master_catalogue_without_demo_vendor_inventory(self):
        seed_catalog_if_empty(self.db)

        self.assertEqual(self.db.query(Category).count(), 6)
        self.assertEqual(self.db.query(Product).count(), 9)
        self.assertEqual(self.db.query(VendorProfile).count(), 0)
        self.assertEqual(self.db.query(VendorInventory).count(), 0)

    def test_vendor_catalogue_lists_master_products_without_existing_inventory(self):
        seed_catalog_if_empty(self.db)

        catalogue = list_catalogue_products(self.db)

        self.assertEqual(catalogue["count"], 9)
        self.assertTrue(all(item["category"]["id"] for item in catalogue["items"]))
        self.assertTrue(all(item["id"] and item["name"] and item["unit"] for item in catalogue["items"]))
        self.assertEqual(self.db.query(VendorInventory).count(), 0)

    def test_editing_shared_catalogue_item_customizes_only_the_vendor_listing(self):
        seed_catalog_if_empty(self.db)
        first_user = User(email="first@example.test", role="vendor", hashed_password="x")
        second_user = User(email="second@example.test", role="vendor", hashed_password="x")
        self.db.add_all([first_user, second_user])
        self.db.flush()
        first_vendor = VendorProfile(
            user_id=first_user.id, business_name="First shop", category="Groceries", city="Meerut"
        )
        second_vendor = VendorProfile(
            user_id=second_user.id, business_name="Second shop", category="Groceries", city="Meerut"
        )
        self.db.add_all([first_vendor, second_vendor])
        self.db.flush()
        product = self.db.query(Product).first()
        first_inventory = VendorInventory(
            vendor_id=first_vendor.id, product_id=product.id, mrp=40,
            selling_price=35, stock_quantity=4, delivery_eta_mins=20,
        )
        second_inventory = VendorInventory(
            vendor_id=second_vendor.id, product_id=product.id, mrp=42,
            selling_price=38, stock_quantity=7, delivery_eta_mins=20,
        )
        self.db.add_all([first_inventory, second_inventory])
        self.db.commit()
        original_name = product.name

        updated = update_inventory(
            first_inventory.id,
            InventoryUpdate(
                name="First shop custom item",
                brand="House brand",
                unit="2 kg",
                mrp=50,
                selling_price=45,
                stock_quantity=9,
            ),
            self.db,
            first_user,
        )

        self.assertEqual(updated["item"]["name"], "First shop custom item")
        self.assertEqual(updated["item"]["stockQuantity"], 9)
        self.assertNotEqual(first_inventory.product_id, product.id)
        self.assertEqual(product.name, original_name)
        self.assertEqual(second_inventory.product_id, product.id)

    def test_uploading_image_for_catalogue_item_keeps_master_image_unchanged(self):
        seed_catalog_if_empty(self.db)
        user = User(email="image-vendor@example.test", role="vendor", hashed_password="x")
        self.db.add(user)
        self.db.flush()
        vendor = VendorProfile(
            user_id=user.id, business_name="Image shop", category="Groceries", city="Meerut"
        )
        self.db.add(vendor)
        self.db.flush()
        product = self.db.query(Product).filter(Product.sku == "NH-PROD-VEG-001").one()
        master_images_before = [
            image.image_url
            for image in self.db.query(ProductImage).filter(ProductImage.product_id == product.id).all()
        ]
        self.db.commit()

        result = add_existing_product_to_inventory(
            InventoryCreate(
                product_id=product.id,
                mrp=40,
                selling_price=35,
                stock_quantity=5,
                image_url="/uploads/product-images/vendor-tomato.png",
            ),
            self.db,
            user,
        )

        vendor_product_id = result["item"]["id"]
        self.assertNotEqual(vendor_product_id, product.id)
        master_images_after = [
            image.image_url
            for image in self.db.query(ProductImage).filter(ProductImage.product_id == product.id).all()
        ]
        self.assertEqual(master_images_after, master_images_before)
        vendor_images = self.db.query(ProductImage).filter(
            ProductImage.product_id == vendor_product_id
        ).order_by(ProductImage.display_order.asc(), ProductImage.id.asc()).all()
        self.assertEqual(vendor_images[0].image_url, "/uploads/product-images/vendor-tomato.png")

    def test_editing_seed_catalogue_image_clones_it_for_the_vendor(self):
        seed_catalog_if_empty(self.db)
        user = User(email="edit-image-vendor@example.test", role="vendor", hashed_password="x")
        self.db.add(user)
        self.db.flush()
        vendor = VendorProfile(
            user_id=user.id, business_name="Image shop", category="Groceries", city="Meerut"
        )
        self.db.add(vendor)
        self.db.flush()
        product = self.db.query(Product).filter(Product.sku == "NH-PROD-VEG-001").one()
        master_images_before = [
            image.image_url
            for image in self.db.query(ProductImage).filter(ProductImage.product_id == product.id).all()
        ]
        inventory = VendorInventory(
            vendor_id=vendor.id,
            product_id=product.id,
            mrp=40,
            selling_price=35,
            stock_quantity=5,
            delivery_eta_mins=20,
        )
        self.db.add(inventory)
        self.db.commit()

        result = update_inventory(
            inventory.id,
            InventoryUpdate(image_url="/uploads/product-images/replacement-tomato.png"),
            self.db,
            user,
        )

        self.assertNotEqual(inventory.product_id, product.id)
        self.assertEqual(result["item"]["imageUrl"], "/uploads/product-images/replacement-tomato.png")
        master_images_after = [
            image.image_url
            for image in self.db.query(ProductImage).filter(ProductImage.product_id == product.id).all()
        ]
        self.assertEqual(master_images_after, master_images_before)

    def test_seed_removes_only_the_legacy_demo_vendor_listings(self):
        seed_catalog_if_empty(self.db)
        demo_user = User(
            email="warehouse-demo@nearhood.invalid",
            username="nearhood_warehouse",
            display_name="Nearhood Demo Market",
            role="vendor",
            hashed_password="not-a-login-password",
            is_verified=False,
        )
        self.db.add(demo_user)
        self.db.flush()
        demo_vendor = VendorProfile(
            user_id=demo_user.id,
            business_name="Nearhood Demo Market",
            category="Groceries",
            city="Meerut",
        )
        self.db.add(demo_vendor)
        self.db.flush()
        product = self.db.query(Product).first()
        self.db.add(VendorInventory(
            vendor_id=demo_vendor.id,
            product_id=product.id,
            mrp=40,
            selling_price=32,
            stock_quantity=45,
            is_available=True,
            delivery_eta_mins=20,
        ))
        self.db.commit()

        seed_catalog_if_empty(self.db)

        self.assertIsNone(self.db.query(User).filter(User.username == "nearhood_warehouse").first())
        self.assertEqual(self.db.query(VendorProfile).count(), 0)
        self.assertEqual(self.db.query(VendorInventory).count(), 0)
        self.assertEqual(self.db.query(Product).count(), 9)


if __name__ == "__main__":
    unittest.main()
