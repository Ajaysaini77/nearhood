import os
import smtplib
import unittest
from unittest.mock import ANY, MagicMock, patch

os.environ.setdefault("JWT_SECRET", "test-only-jwt-secret")

from app.config import SMTPSettings
from app.services import email_service


class EmailServiceTests(unittest.TestCase):
    def setUp(self):
        self.settings = SMTPSettings(
            host="smtp.gmail.com",
            port=587,
            username="nearhood@example.com",
            password="app-password",
            from_email="different@example.com",
            from_name="Nearhood",
        )

    def test_sends_otp_with_starttls_on_port_587(self):
        smtp_client = MagicMock()
        with (
            patch.object(email_service, "get_smtp_settings", return_value=self.settings),
            patch.object(email_service.smtplib, "SMTP", return_value=smtp_client) as smtp,
            patch.object(email_service.smtplib, "SMTP_SSL") as smtp_ssl,
        ):
            email_service.send_otp_email("customer@example.com", "123456")

        smtp.assert_called_once_with("smtp.gmail.com", 587, timeout=15)
        smtp_ssl.assert_not_called()
        self.assertEqual(
            [call[0] for call in smtp_client.__enter__.return_value.method_calls],
            ["ehlo", "starttls", "ehlo", "login", "send_message"],
        )
        smtp_client.__enter__.return_value.starttls.assert_called_once_with(context=ANY)
        message = smtp_client.__enter__.return_value.send_message.call_args.args[0]
        self.assertEqual(message["To"], "customer@example.com")
        self.assertIn(self.settings.username, str(message["From"]))
        self.assertNotIn(self.settings.from_email, str(message["From"]))
        self.assertIn("123456", message.get_content())

    def test_missing_smtp_credentials_fail_without_exposing_otp(self):
        incomplete_settings = SMTPSettings(
            host="",
            port=587,
            username="",
            password="",
            from_email="",
            from_name="Nearhood",
        )
        with (
            patch.object(email_service, "get_smtp_settings", return_value=incomplete_settings),
            patch.object(email_service.smtplib, "SMTP") as smtp,
        ):
            with self.assertRaises(email_service.EmailDeliveryError):
                email_service.send_otp_email("customer@example.com", "123456")

        smtp.assert_not_called()

    def test_sender_rejection_identifies_from_address_configuration(self):
        smtp_client = MagicMock()
        smtp_client.__enter__.return_value.send_message.side_effect = smtplib.SMTPSenderRefused(
            550,
            b"sender rejected",
            self.settings.from_email,
        )
        with (
            patch.object(email_service, "get_smtp_settings", return_value=self.settings),
            patch.object(email_service.smtplib, "SMTP", return_value=smtp_client),
        ):
            with self.assertRaisesRegex(email_service.EmailDeliveryError, "SMTP_FROM_EMAIL"):
                email_service.send_otp_email("customer@example.com", "123456")

    def test_recipient_rejection_identifies_signup_address(self):
        smtp_client = MagicMock()
        smtp_client.__enter__.return_value.send_message.side_effect = smtplib.SMTPRecipientsRefused(
            {"customer@example.com": (550, b"recipient rejected")}
        )
        with (
            patch.object(email_service, "get_smtp_settings", return_value=self.settings),
            patch.object(email_service.smtplib, "SMTP", return_value=smtp_client),
        ):
            with self.assertRaisesRegex(email_service.EmailDeliveryError, "entered during signup"):
                email_service.send_otp_email("customer@example.com", "123456")

    def test_connection_error_identifies_connection_stage(self):
        with (
            patch.object(email_service, "get_smtp_settings", return_value=self.settings),
            patch.object(
                email_service.smtplib,
                "SMTP",
                side_effect=OSError("connection timed out"),
            ),
            self.assertLogs(email_service.logger, level="ERROR"),
        ):
            with self.assertRaisesRegex(email_service.EmailDeliveryError, "during connection"):
                email_service.send_otp_email("customer@example.com", "123456")

    def test_submission_error_identifies_message_submission_stage(self):
        smtp_client = MagicMock()
        smtp_client.__enter__.return_value.send_message.side_effect = ConnectionResetError(
            "connection reset by peer"
        )
        with (
            patch.object(email_service, "get_smtp_settings", return_value=self.settings),
            patch.object(email_service.smtplib, "SMTP", return_value=smtp_client),
            self.assertLogs(email_service.logger, level="ERROR"),
        ):
            with self.assertRaisesRegex(
                email_service.EmailDeliveryError,
                "during message submission",
            ):
                email_service.send_otp_email("customer@example.com", "123456")


if __name__ == "__main__":
    unittest.main()
