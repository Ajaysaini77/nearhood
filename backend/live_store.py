"""Temporary vendor GPS sessions stored in Redis with an in-memory TTL fallback."""

import json
import os
import threading
import time
from typing import Optional

import redis
from redis.exceptions import RedisError


LIVE_TTL_SECONDS = int(os.getenv("LIVE_TTL_SECONDS", "90"))
if LIVE_TTL_SECONDS <= 0:
    raise ValueError("LIVE_TTL_SECONDS must be greater than zero.")

REDIS_URL = os.getenv("REDIS_URL") or os.getenv("KV_URL") or "redis://127.0.0.1:6379/0"
KEY_PREFIX = "nearhood:live:vendor:"

_lock = threading.Lock()
_memory_store: dict[int, tuple[float, dict]] = {}
_redis_client: Optional[redis.Redis] = None


class LiveStoreUnavailable(RuntimeError):
    """Raised if neither Redis nor fallback storage can be used."""


def _get_redis() -> Optional[redis.Redis]:
    global _redis_client
    try:
        if _redis_client is None:
            _redis_client = redis.from_url(
                REDIS_URL,
                decode_responses=True,
                socket_connect_timeout=1.0,
                socket_timeout=1.0,
            )
        _redis_client.ping()
        return _redis_client
    except (RedisError, ValueError, OSError):
        _redis_client = None
        return None


def set_vendor_live(
    vendor_id: int,
    lat: float,
    lng: float,
    business_name: str,
    category: str,
    city: str,
) -> dict:
    payload = {
        "vendor_id": vendor_id,
        "business_name": business_name,
        "category": category,
        "city": city,
        "lat": lat,
        "lng": lng,
        "updated_at": time.time(),
    }
    client = _get_redis()
    if client is not None:
        try:
            client.setex(f"{KEY_PREFIX}{vendor_id}", LIVE_TTL_SECONDS, json.dumps(payload))
            return {**payload, "ttl_seconds": LIVE_TTL_SECONDS, "store": "redis"}
        except RedisError:
            pass

    with _lock:
        _memory_store[vendor_id] = (time.time() + LIVE_TTL_SECONDS, payload)
    return {**payload, "ttl_seconds": LIVE_TTL_SECONDS, "store": "memory"}


def stop_vendor_live(vendor_id: int) -> None:
    client = _get_redis()
    if client is not None:
        try:
            client.delete(f"{KEY_PREFIX}{vendor_id}")
        except RedisError:
            pass
    with _lock:
        _memory_store.pop(vendor_id, None)


def get_vendor_live(vendor_id: int) -> Optional[dict]:
    client = _get_redis()
    if client is not None:
        try:
            key = f"{KEY_PREFIX}{vendor_id}"
            raw = client.get(key)
            if not raw:
                return None
            ttl = client.ttl(key)
            return {**json.loads(raw), "ttl_seconds": max(0, ttl), "store": "redis"}
        except RedisError:
            pass

    now = time.time()
    with _lock:
        entry = _memory_store.get(vendor_id)
        if not entry:
            return None
        expires_at, payload = entry
        if expires_at <= now:
            _memory_store.pop(vendor_id, None)
            return None
        return {**payload, "ttl_seconds": int(expires_at - now), "store": "memory"}


def list_live_vendors() -> list[dict]:
    client = _get_redis()
    if client is not None:
        try:
            keys = list(client.scan_iter(match=f"{KEY_PREFIX}*"))
            if not keys:
                return []
            values = client.mget(keys)
            results = []
            for key, raw in zip(keys, values):
                if raw:
                    ttl = client.ttl(key)
                    results.append({**json.loads(raw), "ttl_seconds": max(0, ttl), "store": "redis"})
            return results
        except RedisError:
            pass

    now = time.time()
    results = []
    expired = []
    with _lock:
        for vid, (expires_at, payload) in _memory_store.items():
            if expires_at <= now:
                expired.append(vid)
            else:
                results.append({**payload, "ttl_seconds": int(expires_at - now), "store": "memory"})
        for vid in expired:
            _memory_store.pop(vid, None)
    return results
