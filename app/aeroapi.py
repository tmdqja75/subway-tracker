"""FlightAware AeroAPI client (Personal tier, billed per call).

Two read calls only: look a flight number up, and fetch one flight's track.
Every call costs money, so nothing here retries; callers decide when to call.
"""

from datetime import datetime

import httpx

BASE_URL = "https://aeroapi.flightaware.com/aeroapi"


class AeroApiError(Exception):
    """reason: authentication | not_found | rate_limited | connection | http"""

    def __init__(self, message: str, *, reason: str):
        super().__init__(message)
        self.reason = reason


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


async def _get(key: str, path: str, params: dict | None = None) -> dict:
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            resp = await client.get(f"{BASE_URL}{path}", headers={"x-apikey": key}, params=params)
    except httpx.HTTPError as e:
        raise AeroApiError(f"AeroAPI unreachable: {e}", reason="connection") from e
    if resp.status_code in (401, 403):
        raise AeroApiError("AeroAPI rejected the API key", reason="authentication")
    if resp.status_code == 404:
        raise AeroApiError("AeroAPI has no such flight", reason="not_found")
    if resp.status_code == 429:
        raise AeroApiError("AeroAPI rate limit reached", reason="rate_limited")
    if resp.status_code >= 300:
        raise AeroApiError(f"AeroAPI error {resp.status_code}", reason="http")
    return resp.json()


async def lookup_flights(key: str, ident: str, start: datetime, end: datetime) -> dict:
    """GET /flights/{ident}; start/end are UTC datetimes."""
    return await _get(key, f"/flights/{ident}", {"start": _iso(start), "end": _iso(end)})


async def fetch_track(key: str, fa_flight_id: str) -> dict:
    """GET /flights/{id}/track. Never asks for estimated positions."""
    return await _get(key, f"/flights/{fa_flight_id}/track")
