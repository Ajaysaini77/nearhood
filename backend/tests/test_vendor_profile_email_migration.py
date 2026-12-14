import unittest

from sqlalchemy import create_engine, inspect, text

from database import _migrate_vendor_profile_columns


class VendorProfileEmailMigrationTests(unittest.TestCase):
    def test_adds_email_and_backfills_existing_profiles_idempotently(self):
        engine = create_engine("sqlite://")
        try:
            with engine.begin() as connection:
                connection.execute(text(
                    "CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR(254) NOT NULL)"
                ))
                connection.execute(text(
                    "CREATE TABLE vendor_profiles ("
                    "id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, "
                    "business_name VARCHAR(80) NOT NULL, category VARCHAR(80) NOT NULL, "
                    "description TEXT NOT NULL, city VARCHAR(80) NOT NULL, "
                    "latitude FLOAT, longitude FLOAT)"
                ))
                connection.execute(text(
                    "INSERT INTO users (id, email) VALUES (1, 'vendor@example.com')"
                ))
                connection.execute(text(
                    "INSERT INTO vendor_profiles "
                    "(id, user_id, business_name, category, description, city) "
                    "VALUES (1, 1, 'Local shop', 'Groceries', '', 'Meerut')"
                ))

            _migrate_vendor_profile_columns(engine)
            _migrate_vendor_profile_columns(engine)

            columns = {column["name"] for column in inspect(engine).get_columns("vendor_profiles")}
            with engine.connect() as connection:
                profile = connection.execute(text(
                    "SELECT email, setup_complete FROM vendor_profiles WHERE id = 1"
                )).one()

            self.assertIn("email", columns)
            self.assertEqual(profile.email, "vendor@example.com")
            self.assertTrue(profile.setup_complete)
        finally:
            engine.dispose()


if __name__ == "__main__":
    unittest.main()
