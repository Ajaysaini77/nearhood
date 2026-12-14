"""Email delivery for account verification codes."""

import logging
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formataddr

from app.config import SMTPConfigurationError, get_smtp_settings


logger = logging.getLogger(__name__)


class EmailDeliveryError(RuntimeError):
    """Raised when an email cannot be delivered."""


def send_otp_email(recipient: str, otp: str) -> None:
    try:
        settings = get_smtp_settings()
    except SMTPConfigurationError as exc:
        raise EmailDeliveryError(str(exc)) from exc

    if not all((settings.host, settings.username, settings.password, settings.from_email)):
        raise EmailDeliveryError(
            "Email delivery is not configured. Set SMTP_HOST, SMTP_USERNAME, "
            "SMTP_PASSWORD, and SMTP_FROM_EMAIL in backend/.env."
        )

    sender_email = (
        settings.username
        if settings.host.casefold() == "smtp.gmail.com"
        else settings.from_email
    )
    message = EmailMessage()
    message["From"] = formataddr((settings.from_name, sender_email))
    message["To"] = recipient
    message["Subject"] = "Your Nearhood verification code"
    message.set_content(
        f"Your Nearhood verification code is {otp}.\n"
        "It expires in 5 minutes.\n"
        "If this wasn't you, ignore this email."
    )

    stage = "connection"
    try:
        with smtplib.SMTP(settings.host, settings.port, timeout=15) as server:
            stage = "TLS negotiation"
            server.ehlo()
            server.starttls(context=ssl.create_default_context())
            server.ehlo()
            stage = "authentication"
            server.login(settings.username, settings.password)
            stage = "message submission"
            server.send_message(message)
    except smtplib.SMTPAuthenticationError as exc:
        logger.error("SMTP authentication was rejected by %s", settings.host)
        raise EmailDeliveryError(
            "SMTP authentication failed. Check the Gmail address and App Password."
        ) from exc
    except smtplib.SMTPSenderRefused as exc:
        logger.error("SMTP sender address was rejected by %s (code %s)", settings.host, exc.smtp_code)
        raise EmailDeliveryError(
            "Gmail rejected SMTP_FROM_EMAIL. Use the same Gmail address as SMTP_USERNAME, "
            "or a Gmail alias configured for that account."
        ) from exc
    except smtplib.SMTPRecipientsRefused as exc:
        logger.error("SMTP recipient address was rejected by %s", settings.host)
        raise EmailDeliveryError(
            "Gmail rejected the email address entered during signup. Check that address."
        ) from exc
    except OSError as exc:
        logger.exception("SMTP transport failed during %s via %s", stage, settings.host)
        raise EmailDeliveryError(
            f"SMTP transport failed during {stage.lower()}. Check backend logs for details."
        ) from exc
    except smtplib.SMTPException as exc:
        response_code = getattr(exc, "smtp_code", None)
        logger.error(
            "SMTP delivery failed through %s (%s, code %s)",
            settings.host,
            type(exc).__name__,
            response_code,
        )
        raise EmailDeliveryError(
            f"Gmail SMTP rejected the email ({type(exc).__name__}, code {response_code or 'unknown'}). "
            "Check the sender address and Gmail App Password."
        ) from exc
