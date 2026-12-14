"""Application configuration loaded from the backend environment file."""

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv


BACKEND_DIR = Path(__file__).resolve().parents[1]
load_dotenv(BACKEND_DIR / ".env")

JWT_SECRET = os.environ["JWT_SECRET"]
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "0") == "1"
COOKIE_SAMESITE = os.getenv(
    "COOKIE_SAMESITE",
    "none" if COOKIE_SECURE else "lax",
).strip().lower()
if COOKIE_SAMESITE not in {"lax", "strict", "none"}:
    COOKIE_SAMESITE = "none" if COOKIE_SECURE else "lax"


class SMTPConfigurationError(ValueError):
    """Raised when SMTP environment settings are invalid."""


@dataclass(frozen=True)
class SMTPSettings:
    host: str
    port: int
    username: str
    password: str
    from_email: str
    from_name: str


def get_smtp_settings() -> SMTPSettings:
    try:
        port = int(os.getenv("SMTP_PORT", "587"))
    except ValueError as exc:
        raise SMTPConfigurationError("SMTP_PORT must be set to 587.") from exc

    if port != 587:
        raise SMTPConfigurationError("Gmail SMTP must use port 587 with STARTTLS.")

    username = os.getenv("SMTP_USERNAME", "").strip()
    return SMTPSettings(
        host=os.getenv("SMTP_HOST", "").strip(),
        port=port,
        username=username,
        password=os.getenv("SMTP_PASSWORD", "").strip().replace(" ", ""),
        from_email=os.getenv("SMTP_FROM_EMAIL", "").strip() or username,
        from_name=os.getenv("SMTP_FROM_NAME", "Nearhood").strip() or "Nearhood",
    )
