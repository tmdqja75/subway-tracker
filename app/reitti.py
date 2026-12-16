"""Reitti ingest client.

Reitti 4.0 accepts OwnTracks-format points one per request:
POST {url}/api/v1/ingest/owntracks?token={token}
{"_type": "location", "lat": .., "lon": .., "tst": epoch, "acc": meters}
Reitti deduplicates on timestamp, so retrying a partial push is safe.
"""

import asyncio
import time
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone

import httpx

from .models import TrackPoint

ACC_REAL = 50  # station-anchored points
ACC_ESTIMATED = 100  # interpolated / time-based points; matches Reitti's default anomaly threshold


class ReittiError(Exception):
    """A retryable transfer failure with UI-safe diagnostic metadata."""

    def __init__(self, message: str, *, reason: str = "unknown", sent_points: int = 0):
        super().__init__(message)
        self.reason = reason
        self.sent_points = sent_points


async def push_points(
    base_url: str,
    token: str,
    points: list[TrackPoint],
    *,
    on_progress: Callable[[int], Awaitable[None]] | None = None,
) -> int:
    """Push all points; returns count sent. Raises ReittiError on failure."""
    url = f"{base_url.rstrip('/')}/api/v1/ingest/owntracks"
    sent = 0
    async with httpx.AsyncClient(timeout=15) as client:
        for p in points:
            body = {
                "_type": "location",
                "lat": p.lat,
                "lon": p.lon,
                "tst": p.ts,
                "acc": ACC_ESTIMATED if p.estimated else ACC_REAL,
            }
            for attempt in range(3):
                try:
                    resp = await client.post(url, params={"token": token}, json=body)
                    if resp.status_code < 300:
                        break
                    if resp.status_code in (401, 403):
                        raise ReittiError(
                            f"Reitti auth failed ({resp.status_code})",
                            reason="authentication",
                            sent_points=sent,
                        )
                except httpx.HTTPError as e:
                    if attempt == 2:
                        raise ReittiError(
                            f"Reitti unreachable after {sent} points: {e}",
                            reason="connection",
                            sent_points=sent,
                        ) from e
                await asyncio.sleep(1 + attempt)
            else:
                raise ReittiError(
                    f"Reitti rejected point after {sent} sent",
                    reason="rejected",
                    sent_points=sent,
                )
            sent += 1
            if on_progress:
                await on_progress(sent)
            await asyncio.sleep(0.05)  # be gentle
    return sent


async def commit_workbench_patch(
    base_url: str,
    token: str,
    device_id: str,
    t_start_ms: int,
    t_end_ms: int,
) -> str | None:
    """Stitch a device's data onto the main timeline (the Workbench "insert" + "save" action).

    Returns Reitti's commit job id; the rebuild runs asynchronously after this returns.

    Same API token as ingest authenticates this call (it resolves to the same
    user+device via reitti's TokenAuthenticationFilter).
    """
    url = f"{base_url.rstrip('/')}/api/v2/workbench/commit"
    body = {
        "editStore": {
            "patches": [
                {"seq": 0, "tStart": t_start_ms, "tEnd": t_end_ms, "deviceId": device_id}
            ]
        }
    }
    async with httpx.AsyncClient(timeout=15) as client:
        try:
            resp = await client.post(url, headers={"X-API-Token": token}, json=body)
            resp.raise_for_status()
            data = resp.json()
        except httpx.HTTPError as e:
            raise ReittiError(f"Reitti workbench commit unreachable: {e}", reason="connection") from e
        if not data.get("success"):
            raise ReittiError(
                f"Reitti workbench commit failed: {data.get('message')}", reason="rejected"
            )
        return data.get("jobId")


async def wait_for_workbench_job(
    base_url: str, token: str, job_id: str, *, timeout: float = 60, interval: float = 2
) -> None:
    """Poll a Workbench commit job until it is done; raise ReittiError unless it succeeded."""
    url = f"{base_url.rstrip('/')}/api/v2/workbench/jobs/{job_id}"
    deadline = time.monotonic() + timeout
    async with httpx.AsyncClient(timeout=15) as client:
        while True:
            try:
                resp = await client.get(url, headers={"X-API-Token": token})
                resp.raise_for_status()
                data = resp.json()
            except httpx.HTTPError as e:
                raise ReittiError(f"Reitti job status unreachable: {e}", reason="connection") from e
            if data.get("done"):
                if not data.get("success"):
                    raise ReittiError(
                        f"Reitti commit job {data.get('state', 'failed')}", reason="rejected"
                    )
                return
            if time.monotonic() >= deadline:
                raise ReittiError("Reitti commit job did not finish in time", reason="timeout")
            await asyncio.sleep(interval)


OVERLAND_BATCH = 2000


async def push_points_overland(base_url: str, token: str, points: list[TrackPoint]) -> int:
    """Push points as Overland GeoJSON batches (one request per OVERLAND_BATCH points).

    Same dedup as OwnTracks ingest (user, device, timestamp), so a retry is safe.
    """
    url = f"{base_url.rstrip('/')}/api/v1/ingest/overland"
    sent = 0
    async with httpx.AsyncClient(timeout=60) as client:
        for i in range(0, len(points), OVERLAND_BATCH):
            batch = points[i : i + OVERLAND_BATCH]
            body = {
                "locations": [
                    {
                        "type": "Feature",
                        "geometry": {"type": "Point", "coordinates": [p.lon, p.lat]},
                        "properties": {
                            "timestamp": datetime.fromtimestamp(p.ts, timezone.utc).strftime(
                                "%Y-%m-%dT%H:%M:%SZ"
                            ),
                            "horizontal_accuracy": ACC_ESTIMATED if p.estimated else ACC_REAL,
                        },
                    }
                    for p in batch
                ]
            }
            try:
                resp = await client.post(url, params={"token": token}, json=body)
            except httpx.HTTPError as e:
                raise ReittiError(
                    f"Reitti unreachable after {sent} points: {e}",
                    reason="connection",
                    sent_points=sent,
                ) from e
            if resp.status_code in (401, 403):
                raise ReittiError(
                    f"Reitti auth failed ({resp.status_code})",
                    reason="authentication",
                    sent_points=sent,
                )
            if resp.status_code >= 300:
                raise ReittiError(
                    f"Reitti rejected batch after {sent} sent ({resp.status_code})",
                    reason="rejected",
                    sent_points=sent,
                )
            sent += len(batch)
    return sent
