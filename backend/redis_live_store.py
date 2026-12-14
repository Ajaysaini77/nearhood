"""Temporary vendor GPS sessions stored in Redis with an expiry."""

import json
import os
import time
from collections.abc import Callable
from typing import Optional, TypeVar

import redis
from redis.exceptions import RedisError


LIVE_TTL_SECONDS = int(os.getenv("LIVE_TTL_SECONDS", "90"))
if LIVE_TTL_SECONDS <= 0:
    raise ValueError("LIVE_TTL_SECONDS must be greater than zero.")

REDIS_URL = os.getenv("REDIS_URL") or os.getenv("KV_URL") or "redis://127.0.0.1:6379/0"
KEY_PREFIX = "nearhood:live:vendor:"
_redis_client: Optional[redis.Redis] = None
T = TypeVar("T")


class LiveStoreUnavailable(RuntimeError):
    """Raised when Redis cannot provide temporary live-location storage."""


def _get_redis() -> redis.Redis:
    global _redis_client
    if _redis_client is None:
        try:
            _redis_client = redis.from_url(
                REDIS_URL,
                decode_responses=True,
                socket_connect_timeout=1.5,
                socket_timeout=1.5,
            )
        except ValueError as exc:
            raise LiveStoreUnavailable("Live location storage has an invalid Redis URL.") from exc

    try:
        _redis_client.ping()
    except RedisError as exc:
        _redis_client = None
        raise LiveStoreUnavailable("Live location storage is unavailable because Redis cannot be reached.") from exc
    return _redis_client


def _redis_operation(operation: Callable[[redis.Redis], T]) -> T:
    global _redis_client
    client = _get_redis()
    try:
        return operation(client)
    except RedisError as exc:
        _redis_client = None
        raise LiveStoreUnavailable("Live location storage is unavailable because Redis cannot be reached.") from exc


def set_vendor_live(
    vendor_id: int,
    lat: float,
    lng: float,
    business_name: str,
    category: str,
    city: str,
    accuracy_meters: Optional[float] = None,
    location_source: str = "gps",
) -> dict:
    payload = {
        "vendor_id": vendor_id,
        "business_name": business_name,
        "category": category,
        "city": city,
        "lat": lat,
        "lng": lng,
        "accuracy_meters": accuracy_meters,
        "location_source": location_source,
        "updated_at": time.time(),
    }
    _redis_operation(
        lambda client: client.setex(
            f"{KEY_PREFIX}{vendor_id}",
            LIVE_TTL_SECONDS,
            json.dumps(payload),
        )
    )
    return {**payload, "ttl_seconds": LIVE_TTL_SECONDS, "store": "redis"}


def stop_vendor_live(vendor_id: int) -> None:
    _redis_operation(lambda client: client.delete(f"{KEY_PREFIX}{vendor_id}"))


def get_vendor_live(vendor_id: int) -> Optional[dict]:
    def read(client: redis.Redis) -> Optional[dict]:
        key = f"{KEY_PREFIX}{vendor_id}"
        raw = client.get(key)
        if not raw:
            return None
        ttl = client.ttl(key)
        return {**json.loads(raw), "ttl_seconds": max(0, ttl), "store": "redis"}

    return _redis_operation(read)


def list_live_vendors() -> list[dict]:
    def read(client: redis.Redis) -> list[dict]:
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

    return _redis_operation(read)
