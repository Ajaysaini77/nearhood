import os

from dotenv import load_dotenv
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker


load_dotenv()

def _normalize_database_url(url: str) -> str:
    """Normalize managed PostgreSQL URLs to use the installed psycopg v3 driver."""
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://"):]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://"):]
    return url


raw_database_url = (
    os.getenv("DATABASE_URL")
    or os.getenv("POSTGRES_URL")
    or os.getenv("POSTGRES_PRISMA_URL")
)
if not raw_database_url:
    raise RuntimeError("DATABASE_URL must be set to the PostgreSQL nearhood_db connection string.")
DATABASE_URL = _normalize_database_url(raw_database_url)
engine_options = {"pool_pre_ping": True}
if DATABASE_URL.startswith("sqlite"):
    engine_options["connect_args"] = {"check_same_thread": False}

engine = create_engine(DATABASE_URL, **engine_options)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _migrate_vendor_profile_columns(database_engine):
    vendor_columns = {column["name"] for column in inspect(database_engine).get_columns("vendor_profiles")}
    with database_engine.begin() as connection:
        if "setup_complete" not in vendor_columns:
            connection.execute(text(
                "ALTER TABLE vendor_profiles "
                "ADD COLUMN setup_complete BOOLEAN NOT NULL DEFAULT TRUE"
            ))
        if "email" not in vendor_columns:
            connection.execute(text(
                "ALTER TABLE vendor_profiles ADD COLUMN email VARCHAR(254)"
            ))
        connection.execute(text(
            "UPDATE vendor_profiles "
            "SET email = (SELECT users.email FROM users "
            "WHERE users.id = vendor_profiles.user_id) "
            "WHERE email IS NULL"
        ))


def init_db():
    from models import Category, Product, ProductImage, User, VendorInventory, VendorProfile, VendorRating
    from seed_catalog import seed_catalog_if_empty

    Base.metadata.create_all(bind=engine)
    _migrate_vendor_profile_columns(engine)
    with SessionLocal() as db:
        seed_catalog_if_empty(db)
