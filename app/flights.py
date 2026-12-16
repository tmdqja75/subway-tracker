"""Flight track logging: AeroAPI track -> Reitti `flight` device -> stitched timeline.

Separate from the subway JourneyManager on purpose (own table, no shared state).
States: needs_choice -> review -> pushed <-> committed. A failed step never moves
the state; it records last_error and the caller may retry (Reitti dedups points,
re-committing a window is idempotent). Nothing runs in the background.
"""

import html
import json
import logging
import re
import time as time_mod
from collections import Counter
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from . import aeroapi, reitti
from .aeroapi import AeroApiError
from .models import TrackPoint
from .reitti import ReittiError

log = logging.getLogger(__name__)

MAX_API_CALLS = 4
MAX_AGE_DAYS = 9
COMMIT_GUARD_SECONDS = 60  # Reitti promotes pushed points a few seconds late; see spec "Spike 2b"
TIME_TOLERANCE = timedelta(hours=3)
ESTIMATED_TYPES = {"O", "D", "S"}  # oceanic, datalink, space-based -> lower accuracy
DROPPED_TYPES = {"P"}  # FlightAware's projected positions are not real fixes
NUMBER_RE = re.compile(r"^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$")


class FlightError(Exception):
    def __init__(self, status: int, reason: str, message: str):
        super().__init__(message)
        self.status = status
        self.reason = reason
        self.message = message


# ---------------------------------------------------------------- pure functions


def _ts(iso: str | None) -> int | None:
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()) if iso else None


def _local(iso_or_ts, tz: str | None) -> datetime | None:
    if iso_or_ts is None:
        return None
    ts = iso_or_ts if isinstance(iso_or_ts, int) else _ts(iso_or_ts)
    return datetime.fromtimestamp(ts, ZoneInfo(tz or "UTC"))


def validate_input(number: str, day: date, now: datetime) -> str:
    number = number.replace(" ", "").upper()
    if not NUMBER_RE.match(number):
        raise FlightError(422, "invalid_number", f"'{number}' is not a flight number like KE17")
    today = now.astimezone(timezone.utc).date()
    if day > today + timedelta(days=1):  # +1: origin may be ahead of UTC
        raise FlightError(422, "future", "that date is in the future; log the flight after landing")
    if (today - day).days > MAX_AGE_DAYS:
        raise FlightError(
            422,
            "too_old",
            "past AeroAPI's 10-day window; Flightradar24 is the manual fallback",
        )
    return number


def lookup_range(day: date, now: datetime) -> tuple[datetime, datetime]:
    """UTC range covering `day` in any origin zone, clamped to what AeroAPI Personal accepts."""
    start = datetime.combine(day - timedelta(days=1), time(), timezone.utc)
    end = datetime.combine(day + timedelta(days=2), time(), timezone.utc)
    now = now.astimezone(timezone.utc)
    return max(start, now - timedelta(days=10) + timedelta(minutes=5)), min(end, now + timedelta(days=2))


def pick_candidates(lookup_json: dict, day: date, at: time | None) -> list[dict]:
    """Flights whose scheduled departure, in the origin's local zone, is on `day` (and near `at`)."""
    out = []
    for f in lookup_json.get("flights") or []:
        origin = f.get("origin") or {}
        dep = _local(f.get("scheduled_out") or f.get("actual_out"), origin.get("timezone"))
        if dep is None or dep.date() != day:
            continue
        if at is not None:
            wanted = datetime.combine(day, at, dep.tzinfo)
            if abs(dep - wanted) > TIME_TOLERANCE:
                continue
        out.append(f)
    return out


def derive_points(track_json: dict) -> list[TrackPoint]:
    by_ts: dict[int, TrackPoint] = {}
    for p in track_json.get("positions") or []:
        kind = p.get("update_type")
        if kind in DROPPED_TYPES or p.get("latitude") is None or p.get("longitude") is None:
            continue
        ts = _ts(p["timestamp"])
        by_ts.setdefault(
            ts,
            TrackPoint(lat=p["latitude"], lon=p["longitude"], ts=ts, estimated=kind in ESTIMATED_TYPES),
        )
    return [by_ts[k] for k in sorted(by_ts)]


def resolve_window(flight: dict, points: list[TrackPoint]) -> tuple[int, int, str]:
    """Takeoff -> touchdown; end-exclusive (+1 s) because Reitti's Workbench range is [start, end)."""
    off, on = _ts(flight.get("actual_off")), _ts(flight.get("actual_on"))
    if (off is None or on is None) and not points:
        raise FlightError(422, "no_window", "no takeoff/touchdown times and no track points")
    start = off if off is not None else points[0].ts
    end = (on if on is not None else points[-1].ts) + 1
    source = f"{'off' if off is not None else 'first'}_{'on' if on is not None else 'last'}"
    return start, end, source


def summarize(flight: dict, track_json: dict, window: tuple[int, int, str]) -> dict:
    origin, dest = flight.get("origin") or {}, flight.get("destination") or {}
    otz, dtz = origin.get("timezone"), dest.get("timezone")
    positions = [p for p in track_json.get("positions") or [] if p.get("update_type") not in DROPPED_TYPES]
    points = derive_points(track_json)
    gap, gap_at = 0, None
    for a, b in zip(points, points[1:]):
        if b.ts - a.ts > gap:
            gap, gap_at = b.ts - a.ts, a.ts
    fmt = lambda d: d.strftime("%Y-%m-%d %H:%M %Z") if d else None  # noqa: E731
    return {
        "flight": flight.get("ident"),
        "fa_flight_id": flight.get("fa_flight_id"),
        "operator": flight.get("operator"),
        "origin": origin.get("code_iata") or origin.get("code"),
        "destination": dest.get("code_iata") or dest.get("code"),
        "diverted": bool(flight.get("diverted")),
        "gate_out": fmt(_local(flight.get("actual_out"), otz)),
        "takeoff": fmt(_local(window[0], otz)),
        "touchdown": fmt(_local(window[1] - 1, dtz)),
        "gate_in": fmt(_local(flight.get("actual_in"), dtz)),
        "window_start": window[0],
        "window_end": window[1],
        "window_source": window[2],
        "points": len(points),
        "points_by_type": dict(Counter(p.get("update_type") for p in positions)),
        "dropped_projected": sum(
            1 for p in track_json.get("positions") or [] if p.get("update_type") in DROPPED_TYPES
        ),
        "longest_gap_min": round(gap / 60, 1),
        "longest_gap_at": fmt(_local(gap_at, otz)) if gap_at else None,
    }


def _candidate(f: dict) -> dict:
    origin, dest = f.get("origin") or {}, f.get("destination") or {}
    dep = _local(f.get("scheduled_out") or f.get("actual_out"), origin.get("timezone"))
    return {
        "fa_flight_id": f.get("fa_flight_id"),
        "flight": f.get("ident"),
        "origin": origin.get("code_iata") or origin.get("code"),
        "destination": dest.get("code_iata") or dest.get("code"),
        "scheduled_out": dep.strftime("%Y-%m-%d %H:%M %Z") if dep else None,
        "landed": bool(f.get("actual_on")),
        "cancelled": bool(f.get("cancelled")),
    }


STATE_NOTES = {
    "review": "check it, then Send to Reitti",
    "pushed": f"look in Reitti Workbench, then Commit (after {COMMIT_GUARD_SECONDS} s)",
    "committed": "on the main timeline",
}


def message(payload: dict) -> str:
    if payload["state"] == "needs_choice":
        lines = [f"{payload['number']} {payload['date']}: choose one"]
        lines += [
            f"{i}) {c['flight']} {c['origin']}→{c['destination']} {c['scheduled_out']}"
            + ("" if c["landed"] else " (not landed)")
            + (" (cancelled)" if c["cancelled"] else "")
            for i, c in enumerate(payload["candidates"], 1)
        ]
        return "\n".join(lines)
    s = payload["summary"]
    parts = [
        f"{s['flight']} {s['origin']}→{s['destination']}" + (" (diverted)" if s["diverted"] else ""),
        f"off {s['takeoff'][11:]}",
        f"on {s['touchdown'][11:]}",
        f"{s['points']} pts",
        f"longest gap {s['longest_gap_min']} min",
    ]
    if payload.get("pushed_points") and payload["state"] != "review":
        parts.append(f"pushed {payload['pushed_points']}")
    parts.append(f"{payload['state']}: {STATE_NOTES[payload['state']]}")
    return " · ".join(parts)


# ---------------------------------------------------------------- service


def _payload(row: dict) -> dict:
    payload = {
        "id": row["id"],
        "state": row["state"],
        "number": row["number_input"],
        "date": row["date_input"],
        "api_calls": row["api_calls"],
        "pushed_points": row["pushed_points"],
        "last_error": row["last_error"],
        "last_error_reason": row["last_error_reason"],
        "candidates": json.loads(row["candidates_json"]) if row["candidates_json"] else [],
        "summary": None,
    }
    if row["track_json"]:
        payload["summary"] = summarize(
            _flight(row),
            json.loads(row["track_json"]),
            (row["window_start"], row["window_end"], row["window_source"]),
        )
    payload["message"] = message(payload)
    return payload


def _flight(row: dict, fa_flight_id: str | None = None) -> dict:
    wanted = fa_flight_id or row["fa_flight_id"]
    for f in json.loads(row["lookup_json"]).get("flights") or []:
        if f.get("fa_flight_id") == wanted:
            return f
    raise FlightError(409, "unknown_flight", "that flight is not one of the candidates")


def _require(db, flight_id: int, *states: str) -> dict:
    row = db.get_flight(flight_id)
    if row is None:
        raise FlightError(404, "not_found", "no such flight record")
    if row["state"] not in states:
        raise FlightError(409, "wrong_state", f"not allowed while the flight is {row['state']}")
    return row


def _check_flyable(f: dict) -> None:
    if f.get("cancelled"):
        raise FlightError(409, "cancelled", "flight was cancelled")
    if not f.get("actual_on"):
        raise FlightError(409, "not_landed", "not landed yet; try again after landing")


def _aero(e: AeroApiError) -> FlightError:
    return FlightError(404 if e.reason == "not_found" else 502, e.reason, str(e))


async def _track_fields(settings, f: dict) -> dict:
    track = await aeroapi.fetch_track(settings.aeroapi_key, f["fa_flight_id"])
    points = derive_points(track)
    if not points:
        raise FlightError(502, "no_track", "AeroAPI returned no positions for this flight")
    start, end, source = resolve_window(f, points)
    return {
        "fa_flight_id": f["fa_flight_id"],
        "track_json": json.dumps(track),
        "window_start": start,
        "window_end": end,
        "window_source": source,
        "state": "review",
    }


async def create(db, settings, number: str, day: date, at: time | None, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    number = validate_input(number, day, now)
    start, end = lookup_range(day, now)
    try:
        lookup = await aeroapi.lookup_flights(settings.aeroapi_key, number, start, end)
    except AeroApiError as e:
        raise _aero(e) from e
    log.info("flight lookup %s %s -> %s flights", number, day, len(lookup.get("flights") or []))
    if not lookup.get("flights"):
        raise FlightError(404, "not_found", f"AeroAPI has no {number} around {day}")
    row = {
        "number_input": number,
        "date_input": day.isoformat(),
        "time_input": at.strftime("%H:%M") if at else None,
        "lookup_json": json.dumps(lookup),
        "api_calls": 1,
    }
    matches = pick_candidates(lookup, day, at)
    if len(matches) == 1:
        _check_flyable(matches[0])
        try:
            fields = await _track_fields(settings, matches[0])
        except AeroApiError as e:
            raise _aero(e) from e
        flight_id = db.insert_flight(**{**row, **fields, "api_calls": 2})
    else:
        # 0 exact matches: offer everything AeroAPI returned nearby; never guess.
        candidates = [_candidate(f) for f in (matches or lookup["flights"])]
        flight_id = db.insert_flight(**row, state="needs_choice", candidates_json=json.dumps(candidates))
    return _payload(db.get_flight(flight_id))


async def choose(db, settings, flight_id: int, fa_flight_id: str) -> dict:
    row = _require(db, flight_id, "needs_choice")
    if fa_flight_id not in {c["fa_flight_id"] for c in json.loads(row["candidates_json"])}:
        raise FlightError(409, "unknown_flight", "that flight is not one of the candidates")
    f = _flight(row, fa_flight_id)
    _check_flyable(f)
    if row["api_calls"] >= MAX_API_CALLS:
        raise FlightError(429, "call_cap", "paid call limit reached for this flight")
    db.update_flight(flight_id, api_calls=row["api_calls"] + 1)
    try:
        fields = await _track_fields(settings, f)
    except AeroApiError as e:
        db.update_flight(flight_id, last_error=str(e), last_error_reason=e.reason)
        raise _aero(e) from e
    db.update_flight(flight_id, **fields, last_error=None, last_error_reason=None)
    return _payload(db.get_flight(flight_id))


async def push(db, settings, flight_id: int, now: float | None = None) -> dict:
    row = _require(db, flight_id, "review", "pushed")
    points = derive_points(json.loads(row["track_json"]))
    try:
        sent = await reitti.push_points_overland(settings.reitti_url, settings.reitti_flight_token, points)
    except ReittiError as e:
        db.update_flight(flight_id, last_error=str(e), last_error_reason=e.reason)
        log.warning("flight push failed row=%s: %s", flight_id, e)
        raise FlightError(502, e.reason, str(e)) from e
    log.info("flight push row=%s points=%s", flight_id, sent)
    db.update_flight(
        flight_id,
        state="pushed",
        pushed_points=sent,
        pushed_at=int(now if now is not None else time_mod.time()),
        last_error=None,
        last_error_reason=None,
    )
    return _payload(db.get_flight(flight_id))


async def _stitch(db, settings, row: dict, device_id: str, new_state: str, **job_kw) -> dict:
    try:
        job_id = await reitti.commit_workbench_patch(
            settings.reitti_url,
            settings.reitti_flight_token,
            device_id,
            row["window_start"] * 1000,
            row["window_end"] * 1000,
        )
        if not job_id:
            raise ReittiError("Reitti returned no commit job id", reason="rejected")
        db.update_flight(row["id"], commit_job_id=job_id)
        await reitti.wait_for_workbench_job(settings.reitti_url, settings.reitti_flight_token, job_id, **job_kw)
    except ReittiError as e:
        db.update_flight(row["id"], last_error=str(e), last_error_reason=e.reason)
        log.warning("flight %s failed row=%s: %s", new_state, row["id"], e)
        raise FlightError(502, e.reason, str(e)) from e
    log.info("flight %s row=%s device=%s", "commit" if new_state == "committed" else "undo", row["id"], device_id)
    db.update_flight(
        row["id"],
        state=new_state,
        committed_at=int(time_mod.time()) if new_state == "committed" else None,
        last_error=None,
        last_error_reason=None,
    )
    return _payload(db.get_flight(row["id"]))


async def commit(db, settings, flight_id: int, now: float | None = None, **job_kw) -> dict:
    row = _require(db, flight_id, "pushed")
    wait = COMMIT_GUARD_SECONDS - ((now if now is not None else time_mod.time()) - row["pushed_at"])
    if wait > 0:
        raise FlightError(
            409, "too_soon", f"Reitti is still storing the points; try again in {int(wait) + 1} s"
        )
    return await _stitch(db, settings, row, settings.reitti_flight_device_id, "committed", **job_kw)


async def undo(db, settings, flight_id: int, **job_kw) -> dict:
    row = _require(db, flight_id, "committed")
    return await _stitch(db, settings, row, settings.reitti_default_device_id, "pushed", **job_kw)


def delete(db, flight_id: int) -> dict:
    # Once pushed, the points live in Reitti for good (it cannot delete them), so the record stays.
    _require(db, flight_id, "needs_choice", "review")
    db.delete_flight(flight_id)
    return {"id": flight_id, "deleted": True}


def get(db, flight_id: int) -> dict:
    row = db.get_flight(flight_id)
    if row is None:
        raise FlightError(404, "not_found", "no such flight record")
    return _payload(row)


def list_recent(db, limit: int = 20) -> list[dict]:
    return [_payload(r) for r in db.list_flights(limit)]


# ---------------------------------------------------------------- map page

MAP_GAP_SECONDS = 600  # longer than this between two fixes is drawn as "no data", not as a path

MAP_HTML = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body,#map{height:100%;margin:0;font:13px -apple-system,system-ui,sans-serif}
#info{position:absolute;z-index:1000;left:8px;right:8px;bottom:12px;background:#fffe;padding:8px 10px;
border-radius:8px;box-shadow:0 1px 6px #0004;line-height:1.4}</style></head>
<body><div id="map"></div><div id="info"></div><script>
const D = __DATA__;
const map = L.map("map", {zoomControl: false});
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  {maxZoom: 12, attribution: "&copy; OpenStreetMap"}).addTo(map);
let prev = null, seg = [], all = [];
const line = s => s.length > 1 && L.polyline(s, {color: "#1f6feb", weight: 4}).addTo(map);
for (const [lat, lon0, ts] of D.points) {
  let lon = lon0;  // unwrap at the 180° meridian so the line doesn't cross the whole map
  if (prev) { while (lon - prev[1] > 180) lon -= 360; while (lon - prev[1] < -180) lon += 360; }
  if (prev && ts - prev[2] > D.gap) {
    line(seg); seg = [];
    L.polyline([[prev[0], prev[1]], [lat, lon]], {color: "#d00", weight: 2, dashArray: "4 8"})
      .bindTooltip(`no data for ${Math.round((ts - prev[2]) / 60)} min`).addTo(map);
  }
  prev = [lat, lon, ts]; seg.push([lat, lon]); all.push([lat, lon]);
}
line(seg);
if (all.length) {
  L.circleMarker(all[0], {radius: 6, color: "#2f9e44", fillOpacity: 1}).bindTooltip("takeoff").addTo(map);
  L.circleMarker(all[all.length - 1], {radius: 6, color: "#c92a2a", fillOpacity: 1}).bindTooltip("touchdown").addTo(map);
  map.fitBounds(all, {padding: [24, 24]});
}
document.getElementById("info").textContent = D.message;
</script></body></html>"""


def map_html(db, flight_id: int) -> str:
    """A self-contained Leaflet page of the stored track. Reads the stored copy only (no paid call)."""
    row = db.get_flight(flight_id)
    if row is None:
        raise FlightError(404, "not_found", "no such flight record")
    if not row["track_json"]:
        raise FlightError(409, "no_track", "choose the flight first; there is no track yet")
    payload = _payload(row)
    data = {
        "points": [[p.lat, p.lon, p.ts] for p in derive_points(json.loads(row["track_json"]))],
        "gap": MAP_GAP_SECONDS,
        "message": payload["message"],
    }
    # "</" escaped so text from AeroAPI can never close the <script> block
    blob = json.dumps(data).replace("</", "<\\/")
    title = f"{payload['summary']['flight']} {payload['summary']['origin']}→{payload['summary']['destination']}"
    return MAP_HTML.replace("__DATA__", blob).replace("__TITLE__", html.escape(title))
