from datetime import datetime, timezone

import httpx
import pytest
import respx
from httpx import Response

from app.aeroapi import BASE_URL, AeroApiError, fetch_track, lookup_flights

START = datetime(2026, 12, 13, tzinfo=timezone.utc)
END = datetime(2026, 12, 16, tzinfo=timezone.utc)


@respx.mock
async def test_lookup_sends_key_header_and_utc_range():
    route = respx.get(f"{BASE_URL}/flights/KE703").mock(return_value=Response(200, json={"flights": []}))

    assert await lookup_flights("secret", "KE703", START, END) == {"flights": []}

    req = route.calls.last.request
    assert req.headers["x-apikey"] == "secret"
    assert req.url.params["start"] == "2026-12-13T00:00:00Z"
    assert req.url.params["end"] == "2026-12-16T00:00:00Z"


@respx.mock
async def test_track_never_requests_estimated_positions():
    route = respx.get(f"{BASE_URL}/flights/KAL703-1/track").mock(
        return_value=Response(200, json={"positions": []})
    )

    await fetch_track("secret", "KAL703-1")

    assert "include_estimated_positions" not in route.calls.last.request.url.params


@pytest.mark.parametrize(
    ("status", "reason"),
    [(401, "authentication"), (403, "authentication"), (404, "not_found"), (429, "rate_limited"), (500, "http")],
)
@respx.mock
async def test_status_mapping_without_retry(status, reason):
    route = respx.get(f"{BASE_URL}/flights/KE703").mock(return_value=Response(status))

    with pytest.raises(AeroApiError) as e:
        await lookup_flights("secret", "KE703", START, END)

    assert e.value.reason == reason
    assert route.call_count == 1  # paid calls are never retried


@respx.mock
async def test_connection_error():
    respx.get(f"{BASE_URL}/flights/KAL1/track").mock(side_effect=httpx.ConnectError("down"))

    with pytest.raises(AeroApiError) as e:
        await fetch_track("secret", "KAL1")

    assert e.value.reason == "connection"
