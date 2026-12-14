import fnmatch
import time
import unittest
from unittest.mock import patch

import redis_live_store as live_store


class FakeRedis:
    def __init__(self):
        self.values = {}

    def ping(self):
        return True

    def setex(self, key, ttl, value):
        self.values[key] = (time.time() + ttl, value)

    def get(self, key):
        entry = self.values.get(key)
        if not entry:
            return None
        expires_at, value = entry
        if expires_at <= time.time():
            self.values.pop(key, None)
            return None
        return value

    def ttl(self, key):
        entry = self.values.get(key)
        return max(0, int(entry[0] - time.time())) if entry else -2

    def scan_iter(self, match):
        return iter(key for key in self.values if fnmatch.fnmatch(key, match))

    def mget(self, keys):
        return [self.get(key) for key in keys]

    def delete(self, key):
        return self.values.pop(key, None) is not None


class LiveStoreTests(unittest.TestCase):
    def test_live_session_is_redis_backed_and_can_be_stopped(self):
        fake_redis = FakeRedis()
        with patch.object(live_store, "_get_redis", return_value=fake_redis):
            session = live_store.set_vendor_live(
                7, 28.9, 77.7, "Shop", "Food", "Meerut", accuracy_meters=35
            )
            self.assertEqual(session["store"], "redis")
            self.assertEqual(live_store.get_vendor_live(7)["lat"], 28.9)
            self.assertEqual(live_store.get_vendor_live(7)["accuracy_meters"], 35)
            self.assertEqual(live_store.get_vendor_live(7)["location_source"], "gps")
            self.assertEqual(len(live_store.list_live_vendors()), 1)

            live_store.stop_vendor_live(7)
            self.assertIsNone(live_store.get_vendor_live(7))

    def test_location_ping_replaces_coordinates_and_renews_expiry(self):
        fake_redis = FakeRedis()
        with patch.object(live_store, "_get_redis", return_value=fake_redis):
            live_store.set_vendor_live(7, 28.9, 77.7, "Shop", "Food", "Meerut")
            first_expiry = fake_redis.values[f"{live_store.KEY_PREFIX}7"][0]

            updated = live_store.set_vendor_live(7, 29.0, 77.8, "Shop", "Food", "Meerut")

            self.assertEqual(updated["lat"], 29.0)
            self.assertEqual(updated["lng"], 77.8)
            self.assertGreaterEqual(
                fake_redis.values[f"{live_store.KEY_PREFIX}7"][0],
                first_expiry,
            )
            self.assertEqual(live_store.get_vendor_live(7)["lng"], 77.8)

    def test_unavailable_redis_is_not_replaced_by_process_memory(self):
        with patch.object(
            live_store,
            "_get_redis",
            side_effect=live_store.LiveStoreUnavailable("Redis unavailable."),
        ):
            with self.assertRaises(live_store.LiveStoreUnavailable):
                live_store.set_vendor_live(7, 28.9, 77.7, "Shop", "Food", "Meerut")
