import unittest

from pydantic import ValidationError

from live import LivePingPayload, is_acceptable_live_session


class LivePingPayloadTests(unittest.TestCase):
    def test_accuracy_must_be_present_and_at_most_100_meters(self):
        valid = LivePingPayload(lat=28.9, lng=77.7, accuracy_meters=100)
        self.assertEqual(valid.accuracy_meters, 100)

        with self.assertRaises(ValidationError):
            LivePingPayload(lat=28.9, lng=77.7, accuracy_meters=100.1)

        with self.assertRaises(ValidationError):
            LivePingPayload(lat=28.9, lng=77.7)

    def test_discovery_omits_coarse_gps_but_keeps_explicit_shop_pins(self):
        self.assertTrue(is_acceptable_live_session({
            "location_source": "gps",
            "accuracy_meters": 35,
        }))
        self.assertFalse(is_acceptable_live_session({
            "location_source": "gps",
            "accuracy_meters": 200000,
        }))
        self.assertFalse(is_acceptable_live_session({
            "location_source": "gps",
            "accuracy_meters": None,
        }))
        self.assertTrue(is_acceptable_live_session({
            "location_source": "shop_pin",
            "accuracy_meters": None,
        }))
