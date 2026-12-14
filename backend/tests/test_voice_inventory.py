import unittest

from models import Category
from voice_inventory import _transliterate_hindi, extract_inventory_draft, extract_inventory_drafts


class VoiceInventoryDraftTests(unittest.TestCase):
    def test_extracts_inventory_fields_from_whisper_transcript(self):
        categories = [Category(id=3, name="Groceries")]
        draft = extract_inventory_draft(
            "Product name is tomatoes, brand Local Farm, pack size 1 kg, "
            "MRP is 60, selling price 50, stock 8, Groceries",
            categories,
        )

        self.assertEqual(
            draft,
            {
                "name": "tomatoes",
                "brand": "Local Farm",
                "unit": "1 kg",
                "mrp": 60.0,
                "selling_price": 50.0,
                "quantity": 8,
                "category_id": 3,
            },
        )

    def test_leaves_unrecognized_values_empty_instead_of_guessing(self):
        draft = extract_inventory_draft("Add potatoes", [])

        self.assertEqual(draft["name"], "potatoes")
        self.assertIsNone(draft["mrp"])
        self.assertIsNone(draft["selling_price"])
        self.assertIsNone(draft["quantity"])
        self.assertIsNone(draft["category_id"])

    def test_extracts_and_romanizes_hindi_inventory_fields(self):
        categories = [Category(id=8, name="Vegetables & Fruits")]
        transcript = _transliterate_hindi(
            "प्रोडक्ट का नाम टमाटर, कैटेगरी सब्जी, पैक साइज एक किलो, "
            "एमआरपी 60, सेलिंग प्राइस पचास, स्टॉक आठ"
        )
        draft = extract_inventory_draft(
            transcript,
            categories,
        )

        self.assertTrue(transcript.isascii())
        self.assertEqual(draft, {
            "name": "tamatara",
            "brand": "",
            "unit": "1 kilo",
            "mrp": 60.0,
            "selling_price": 50.0,
            "quantity": 8,
            "category_id": 8,
        })

    def test_extracts_multiple_products_and_splits_subtype_stock(self):
        categories = [Category(id=8, name="Vegetables & Fruits")]
        drafts = extract_inventory_drafts(
            "I have 10 kg potato, 15k onion but 5kg is small size onion "
            "which has 25% less price",
            categories,
        )

        self.assertEqual(
            [(draft["name"], draft["quantity"], draft["unit"], draft["category_id"]) for draft in drafts],
            [
                ("potato", 10, "1 kg", 8),
                ("onion", 10, "1 kg", 8),
                ("small size onion", 5, "1 kg", 8),
            ],
        )
        self.assertIsNone(drafts[2]["selling_price"])

    def test_applies_variant_discount_only_when_base_price_is_spoken(self):
        categories = [Category(id=8, name="Vegetables & Fruits")]
        drafts = extract_inventory_drafts(
            "10 kg potato MRP 120 selling price 100, "
            "5 kg is small size potato 25% less",
            categories,
        )

        self.assertEqual(drafts[0]["selling_price"], 100)
        self.assertEqual(drafts[1]["name"], "small size potato")
        self.assertEqual(drafts[1]["selling_price"], 75)
        self.assertEqual(drafts[0]["quantity"], 5)

    def test_extracts_hindi_free_text_and_romanizes_product_variants(self):
        categories = [Category(id=8, name="Vegetables & Fruits")]
        transcript = _transliterate_hindi(
            "मेरे पास दस किलो आलू, पंद्रह किलो प्याज लेकिन पांच किलो छोटा प्याज है"
        )
        drafts = extract_inventory_drafts(transcript, categories)

        self.assertEqual(
            [(draft["name"], draft["quantity"], draft["category_id"]) for draft in drafts],
            [("alu", 10, 8), ("pyaja", 10, 8), ("cota pyaja", 5, 8)],
        )

    def test_extracts_hindi_prices_and_applies_percentage_discount(self):
        categories = [Category(id=8, name="Vegetables & Fruits")]
        transcript = _transliterate_hindi(
            "दस किलो आलू एमआरपी 120, बिक्री मूल्य 100, "
            "लेकिन पांच किलो छोटा आलू 25 प्रतिशत कम दाम"
        )
        drafts = extract_inventory_drafts(transcript, categories)

        self.assertEqual(drafts[0]["name"], "alu")
        self.assertEqual(drafts[0]["quantity"], 5)
        self.assertEqual(drafts[1]["name"], "cota alu")
        self.assertEqual(drafts[1]["quantity"], 5)
        self.assertEqual(drafts[1]["selling_price"], 75)

    def test_text_draft_endpoint_returns_vendor_inventory_drafts(self):
        from fastapi.testclient import TestClient

        from app.routes.auth import current_user
        from database import get_db
        from main import app
        from models import User

        class FakeQuery:
            def order_by(self, *args):
                return self

            def all(self):
                return [Category(id=8, name="Vegetables & Fruits")]

        class FakeDatabase:
            def query(self, model):
                return FakeQuery()

        previous_user_override = app.dependency_overrides.get(current_user)
        previous_db_override = app.dependency_overrides.get(get_db)
        app.dependency_overrides[current_user] = lambda: User(id=42, role="vendor")
        app.dependency_overrides[get_db] = lambda: FakeDatabase()
        try:
            response = TestClient(app).post(
                "/api/catalog/inventory/text-draft",
                json={"text": "I have 10 kg potato"},
            )
            hindi_response = TestClient(app).post(
                "/api/catalog/inventory/text-draft",
                json={"text": "मेरे पास दस किलो आलू"},
            )
        finally:
            if previous_user_override is None:
                app.dependency_overrides.pop(current_user, None)
            else:
                app.dependency_overrides[current_user] = previous_user_override
            if previous_db_override is None:
                app.dependency_overrides.pop(get_db, None)
            else:
                app.dependency_overrides[get_db] = previous_db_override

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["drafts"][0]["name"], "potato")
        self.assertEqual(response.json()["drafts"][0]["quantity"], 10)
        self.assertEqual(hindi_response.status_code, 200)
        self.assertEqual(hindi_response.json()["drafts"][0]["name"], "alu")
        self.assertEqual(hindi_response.json()["drafts"][0]["quantity"], 10)
