"""
Nearhood authentication:
Email + password for sign-in; registration uses a six-digit email OTP.

User accounts are persisted in the configured SQL database. OTPs remain
short-lived, process-local state.
"""

import hashlib
import hmac
import secrets
import time
from math import ceil
from typing import Literal

import bcrypt
import jwt
from fastapi import (
    APIRouter,
    Cookie,
    Depends,
    HTTPException,
    Response,
)
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import COOKIE_SAMESITE, COOKIE_SECURE, JWT_SECRET
from app.services.email_service import EmailDeliveryError, send_otp_email
from database import get_db
from models import User


router = APIRouter(prefix="/api/auth", tags=["auth"])

COOKIE = "padosi_session"

OTP_TTL = 300
OTP_TRIES = 5
RESEND_GAP = 30
SESSION_TTL = 30 * 24 * 3600

OTPS: dict[str, dict] = {}

# Used to reduce timing differences for unknown users.
DUMMY = bcrypt.hashpw(
    b"dummy-password",
    bcrypt.gensalt(),
)


class Creds(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=72)


class RegistrationCreds(Creds):
    username: str = Field(
        min_length=3,
        max_length=24,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9_.]{1,22}[A-Za-z0-9]$",
    )
    role: Literal["member", "vendor"] = "member"


class Verify(BaseModel):
    email: EmailStr
    otp: str = Field(pattern=r"^\d{6}$")


class EmailOnly(BaseModel):
    email: EmailStr


class ProfileUpdate(BaseModel):
    display_name: str = Field(min_length=1, max_length=60)


class RoleUpdate(BaseModel):
    role: Literal["member", "vendor"]


def norm(email: str) -> str:
    return email.strip().lower()


def mac(email: str, otp: str) -> str:
    """Create an HMAC of the email and OTP."""

    return hmac.new(
        JWT_SECRET.encode(),
        f"{email}:{otp}".encode(),
        hashlib.sha256,
    ).hexdigest()


def issue_otp(email: str) -> tuple[bool, int, bool]:
    """Deliver an OTP and store it only after delivery succeeds."""

    now = time.time()
    old = OTPS.get(email)

    # Keep the existing OTP during the resend cooldown.
    if old and now - old["sent"] < RESEND_GAP:
        return False, ceil(RESEND_GAP - (now - old["sent"])), True

    otp = f"{secrets.randbelow(10**6):06d}"
    try:
        send_otp_email(email, otp)
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    OTPS[email] = {
        "h": mac(email, otp),
        "exp": now + OTP_TTL,
        "tries": 0,
        "sent": now,
    }
    return True, RESEND_GAP, False


def otp_response(email: str) -> dict[str, bool | int]:
    email_sent, resend_after, cooldown = issue_otp(email)
    payload: dict[str, bool | int] = {
        "otp_required": True,
        "email_sent": email_sent,
        "resend_after": resend_after,
        "cooldown": cooldown,
    }
    return payload


def create_session(user: User, response: Response) -> dict[str, int | str | None]:
    token = jwt.encode(
        {
            "sub": str(user.id),
            "exp": int(time.time()) + SESSION_TTL,
        },
        JWT_SECRET,
        algorithm="HS256",
    )

    response.set_cookie(
        COOKIE,
        token,
        httponly=True,
        samesite=COOKIE_SAMESITE,
        secure=COOKIE_SECURE,
        max_age=SESSION_TTL,
        path="/",
    )

    return {
        "id": user.id,
        "email": user.email,
        "username": user.username or "",
        "display_name": user.display_name,
        "role": user.role,
    }


@router.post("/register")
def register(
    c: RegistrationCreds,
    db: Session = Depends(get_db),
):
    email = norm(str(c.email))
    username = c.username.strip().lower()
    user = db.query(User).filter(User.email == email).first()

    if user and user.is_verified:
        raise HTTPException(
            status_code=409,
            detail="This email already has a verified account. Please sign in instead.",
        )

    username_owner = db.query(User).filter(User.username == username).first()
    if username_owner and username_owner.email != email:
        raise HTTPException(
            status_code=409,
            detail="That username is already taken. Choose a different one.",
        )

    password_hash = bcrypt.hashpw(
        c.password.encode(),
        bcrypt.gensalt(),
    ).decode("utf-8")

    if user:
        user.hashed_password = password_hash
        user.username = username
        user.role = c.role
    else:
        user = User(
            email=email,
            username=username,
            role=c.role,
            hashed_password=password_hash,
            is_verified=False,
        )
        db.add(user)

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="That username is already taken. Choose a different one.",
        ) from exc
    return otp_response(email)



@router.post("/login")
def login(
    c: Creds,
    db: Session = Depends(get_db),
):
    email = norm(str(c.email))
    user = db.query(User).filter(User.email == email).first()

    password_hash = user.hashed_password.encode() if user else DUMMY
    password_ok = bcrypt.checkpw(
        c.password.encode(),
        password_hash,
    )

    if not user or not password_ok:
        raise HTTPException(
            status_code=401,
            detail="Wrong email or password.",
        )

    if not user.is_verified:
        raise HTTPException(
            status_code=403,
            detail="Please verify your email by completing registration before signing in.",
        )

    return otp_response(email)


@router.post("/resend-otp")
def resend(
    e: EmailOnly,
    db: Session = Depends(get_db),
):
    email = norm(str(e.email))
    user = db.query(User).filter(User.email == email).first()

    if user:
        return otp_response(email)

    return {"otp_required": True}


@router.post("/verify-otp")
def verify(
    v: Verify,
    res: Response,
    db: Session = Depends(get_db),
):
    email = norm(str(v.email))
    record = OTPS.get(email)

    if (
        not record
        or record["exp"] < time.time()
        or record["tries"] >= OTP_TRIES
    ):
        OTPS.pop(email, None)

        raise HTTPException(
            status_code=400,
            detail="That code expired. Ask for a new one.",
        )

    record["tries"] += 1

    if not hmac.compare_digest(
        record["h"],
        mac(email, v.otp),
    ):
        raise HTTPException(
            status_code=400,
            detail="That code is wrong.",
        )

    user = db.query(User).filter(User.email == email).first()

    if not user:
        OTPS.pop(email, None)
        raise HTTPException(
            status_code=400,
            detail="Account not found. Please register again.",
        )

    OTPS.pop(email, None)
    user.is_verified = True
    db.commit()
    db.refresh(user)

    return create_session(user, res)


def current_user(
    token: str | None = Cookie(default=None, alias=COOKIE),
    db: Session = Depends(get_db),
) -> User:
    try:
        if not token:
            raise ValueError("Missing token")

        payload = jwt.decode(
            token,
            JWT_SECRET,
            algorithms=["HS256"],
        )
        user_id = int(payload["sub"])
    except (jwt.InvalidTokenError, KeyError, TypeError, ValueError):
        raise HTTPException(
            status_code=401,
            detail="Not signed in.",
        ) from None

    user = db.query(User).filter(User.id == user_id).first()

    if not user:
        raise HTTPException(
            status_code=401,
            detail="Not signed in.",
        )

    return user


@router.get("/me")
def me(
    response: Response,
    user: User = Depends(current_user),
):
    return create_session(user, response)


@router.put("/profile")
def update_profile(
    payload: ProfileUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    display_name = payload.display_name.strip()
    if not display_name:
        raise HTTPException(status_code=422, detail="Display name cannot be blank.")
    user.display_name = display_name
    db.commit()
    db.refresh(user)
    return {
        "id": user.id,
        "email": user.email,
        "username": user.username or "",
        "display_name": user.display_name,
        "role": user.role,
    }


@router.put("/role")
def update_role(
    payload: RoleUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    user.role = payload.role
    db.commit()
    db.refresh(user)
    return {
        "id": user.id,
        "email": user.email,
        "username": user.username or "",
        "display_name": user.display_name,
        "role": user.role,
    }


@router.post("/logout")
def logout(res: Response):
    res.delete_cookie(
        COOKIE,
        path="/",
        secure=COOKIE_SECURE,
        httponly=True,
        samesite=COOKIE_SAMESITE,
    )
    return {"ok": True}
