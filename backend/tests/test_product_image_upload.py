import tempfile
import unittest
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient

from catalog import save_product_image


class ProductImageUploadTests(unittest.TestCase):
    def test_saves_supported_image_bytes_under_a_generated_name(self):
        image_bytes = b"\x89PNG\r\n\x1a\n" + b"image-data"
        with tempfile.TemporaryDirectory() as temporary_directory:
            image_url = save_product_image(image_bytes, Path(temporary_directory))
            stored_path = Path(temporary_directory) / Path(image_url).name

            self.assertTrue(image_url.startswith("/uploads/product-images/"))
            self.assertTrue(stored_path.name.endswith(".png"))
            self.assertEqual(stored_path.read_bytes(), image_bytes)

    def test_rejects_non_image_file_content(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            with self.assertRaises(HTTPException) as error:
                save_product_image(b"<script>alert(1)</script>", Path(temporary_directory))

        self.assertEqual(error.exception.status_code, 415)

    def test_vendor_upload_is_available_from_the_static_image_route(self):
        from app.routes.auth import current_user
        from catalog import PRODUCT_IMAGE_DIRECTORY
        from main import app
        from models import User

        previous_override = app.dependency_overrides.get(current_user)
        app.dependency_overrides[current_user] = lambda: User(id=42, role="vendor")
        image_path = None
        try:
            response = TestClient(app).post(
                "/api/catalog/inventory/images",
                files={"image": ("item.png", b"\x89PNG\r\n\x1a\nimage-data", "image/png")},
            )
            self.assertEqual(response.status_code, 201)
            image_url = response.json()["image_url"]
            image_path = PRODUCT_IMAGE_DIRECTORY / Path(image_url).name
            served_image = TestClient(app).get(image_url)
            self.assertEqual(served_image.status_code, 200)
            self.assertEqual(served_image.content, b"\x89PNG\r\n\x1a\nimage-data")
        finally:
            if image_path and image_path.exists():
                image_path.unlink()
            if previous_override is None:
                app.dependency_overrides.pop(current_user, None)
            else:
                app.dependency_overrides[current_user] = previous_override


if __name__ == "__main__":
    unittest.main()
