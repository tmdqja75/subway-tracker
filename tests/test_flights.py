import copy
import json
from datetime import date, datetime, time, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
import respx
from httpx import Response

from app import aeroapi, flights
from app.db import Database
from app.flights import FlightError

SAMPLES = Path(__file__).resolve().parent.parent / "docs" / "api-samples" / "aeroapi"
KE703 = "KAL703-1797037516-schedule-1473p"
KE17 = "KAL17-1797053658-schedule-460p"
NOW = datetime(2026, 12, 16, tzinfo=timezone.utc)
REITTI = "http://reitti.test"


def sample(name: str) -> dict:
    return json.loads((SAMPLES / name).read_text())


LOOKUPS = {"KE703": sample("flights_KE703_iata.json"), "KE17": sample("flights_KE17_iata.json")}
TRACKS = {KE703: sample("track_KAL703_2026-12-14.json"), KE17: sample("track_KAL17_2026-12-14.json")}


def flight_obj(number: str, fa_id: str) -> dict:
    return next(f for f in LOOKUPS[number]["flights"] if f["fa_flight_id"] == fa_id)


@pytest.fixture
def settings():
    return SimpleNamespace(
        aeroapi_key="k",
        reitti_url=REITTI,
        reitti_flight_token="flight-token",
        reitti_flight_device_id="2",
        reitti_default_device_id="1",
        flights_enabled=True,
    )


@pytest.fixture
def db(tmp_path):
    return Database(tmp_path / "tracker.db")


@pytest.fixture
def fake_aeroapi(monkeypatch):
    calls = []

    async def lookup(key, ident, start, end):
        calls.append(("lookup", ident))
        return copy.deepcopy(LOOKUPS[ident])

    async def track(key, fa_id):
        calls.append(("track", fa_id))
        return copy.deepcopy(TRACKS[fa_id])

    monkeypatch.setattr(aeroapi, "lookup_flights", lookup)
    monkeypatch.setattr(aeroapi, "fetch_track", track)
    return calls


# ------------------------------------------------------------- pure functions


def test_pick_candidates_uses_origin_local_date_and_time():
    assert [f["fa_flight_id"] for f in flights.pick_candidates(LOOKUPS["KE703"], date(2026, 12, 14), None)] == [KE703]
    codeshare = sample("flights_DL7835_codeshare.json")
    assert [f["fa_flight_id"] for f in flights.pick_candidates(codeshare, date(2026, 12, 14), None)] == [KE17]
    # KE17 departs 14:30 KST (05:30Z): the ±3 h filter keeps 13:00, drops 09:00
    assert len(flights.pick_candidates(LOOKUPS["KE17"], date(2026, 12, 14), time(13, 0))) == 1
    assert flights.pick_candidates(LOOKUPS["KE17"], date(2026, 12, 14), time(9, 0)) == []


def test_derive_points_drops_projected_and_marks_oceanic_estimated():
    track = copy.deepcopy(TRACKS[KE17])
    track["positions"].append({**track["positions"][5], "timestamp": "2026-12-14T23:00:00Z", "update_type": "P"})

    points = flights.derive_points(track)

    assert len(points) == 461
    assert sum(p.estimated for p in points) == 36  # the 36 "O" positions
    assert [p.ts for p in points] == sorted({p.ts for p in points})


def test_resolve_window_fallback_order():
    f = flight_obj("KE17", KE17)
    points = flights.derive_points(TRACKS[KE17])

    start, end, source = flights.resolve_window(f, points)
    assert (start, end, source) == (
        int(datetime(2026, 12, 14, 5, 53, 13, tzinfo=timezone.utc).timestamp()),
        int(datetime(2026, 12, 14, 16, 15, 10, tzinfo=timezone.utc).timestamp()) + 1,
        "off_on",
    )
    assert flights.resolve_window({**f, "actual_on": None}, points)[2] == "off_last"
    assert flights.resolve_window({**f, "actual_off": None}, points)[2] == "first_on"
    bare = {**f, "actual_off": None, "actual_on": None}
    assert flights.resolve_window(bare, points) == (points[0].ts, points[-1].ts + 1, "first_last")
    with pytest.raises(FlightError):
        flights.resolve_window(bare, [])


def test_summarize_reports_gap_and_local_times():
    f = flight_obj("KE17", KE17)
    window = flights.resolve_window(f, flights.derive_points(TRACKS[KE17]))

    s = flights.summarize(f, TRACKS[KE17], window)

    assert (s["origin"], s["destination"], s["points"]) == ("ICN", "LAX", 461)
    assert s["longest_gap_min"] == 90.0
    assert s["takeoff"] == "2026-12-14 14:53 KST"
    assert s["touchdown"] == "2026-12-14 08:15 PST"  # lands "earlier" on the local clock
    assert s["points_by_type"] == {"A": 414, "O": 36, "Z": 10, "X": 1}


@pytest.mark.parametrize(
    ("number", "day", "reason"),
    [("KE 17!", date(2026, 12, 14), "invalid_number"), ("KE17", date(2026, 12, 18), "future"), ("KE17", date(2026, 12, 6), "too_old")],
)
def test_validate_input_rejects_without_a_call(number, day, reason):
    with pytest.raises(FlightError) as e:
        flights.validate_input(number, day, NOW)
    assert (e.value.status, e.value.reason) == (422, reason)


def test_validate_input_normalizes():
    assert flights.validate_input("ke 703", date(2026, 12, 7), NOW) == "KE703"


# ------------------------------------------------------------- service


async def test_create_exact_match_goes_to_review(db, settings, fake_aeroapi):
    payload = await flights.create(db, settings, "ke703", date(2026, 12, 14), None, now=NOW)

    assert payload["state"] == "review"
    assert payload["api_calls"] == 2
    assert fake_aeroapi == [("lookup", "KE703"), ("track", KE703)]
    assert payload["summary"]["points"] == 240
    assert payload["message"].startswith("KAL703 ICN→NRT · off 11:17 KST · on 13:08 JST · 240 pts")


async def test_create_too_old_makes_no_call(db, settings, fake_aeroapi):
    with pytest.raises(FlightError) as e:
        await flights.create(db, settings, "KE703", date(2026, 12, 5), None, now=NOW)
    assert e.value.status == 422
    assert fake_aeroapi == []
    assert db.list_flights() == []


async def test_create_not_landed_and_cancelled_save_nothing(db, settings, fake_aeroapi, monkeypatch):
    with pytest.raises(FlightError) as not_landed:
        await flights.create(db, settings, "KE703", date(2026, 12, 15), None, now=NOW)
    assert not_landed.value.reason == "not_landed"

    cancelled = copy.deepcopy(LOOKUPS["KE703"])
    for f in cancelled["flights"]:
        f["cancelled"] = True

    async def lookup(*a):
        return cancelled

    monkeypatch.setattr(aeroapi, "lookup_flights", lookup)
    with pytest.raises(FlightError) as e:
        await flights.create(db, settings, "KE703", date(2026, 12, 14), None, now=NOW)
    assert e.value.reason == "cancelled"
    assert db.list_flights() == []


async def test_no_exact_match_offers_choices_then_choose(db, settings, fake_aeroapi):
    payload = await flights.create(db, settings, "KE703", date(2026, 12, 14), time(18, 0), now=NOW)

    assert payload["state"] == "needs_choice"
    assert payload["api_calls"] == 1
    assert KE703 in {c["fa_flight_id"] for c in payload["candidates"]}
    assert "choose one" in payload["message"]

    with pytest.raises(FlightError) as wrong:
        await flights.choose(db, settings, payload["id"], "KAL703-not-a-candidate")
    assert wrong.value.reason == "unknown_flight"

    chosen = await flights.choose(db, settings, payload["id"], KE703)
    assert (chosen["state"], chosen["api_calls"]) == ("review", 2)


async def test_choose_respects_paid_call_cap(db, settings, fake_aeroapi):
    payload = await flights.create(db, settings, "KE703", date(2026, 12, 14), time(18, 0), now=NOW)
    db.update_flight(payload["id"], api_calls=flights.MAX_API_CALLS)

    with pytest.raises(FlightError) as e:
        await flights.choose(db, settings, payload["id"], KE703)

    assert e.value.status == 429
    assert ("track", KE703) not in fake_aeroapi


def mock_reitti(job_state=None):
    ingest = respx.post(f"{REITTI}/api/v1/ingest/overland").mock(return_value=Response(200, json={"result": "ok"}))
    commit = respx.post(f"{REITTI}/api/v2/workbench/commit").mock(
        return_value=Response(200, json={"success": True, "message": "ok", "jobId": "job-1"})
    )
    job = respx.get(f"{REITTI}/api/v2/workbench/jobs/job-1").mock(
        return_value=Response(200, json=job_state or {"done": True, "success": True, "state": "COMPLETED"})
    )
    return ingest, commit, job


@respx.mock
async def test_push_commit_undo_round_trip(db, settings, fake_aeroapi):
    ingest, commit, _ = mock_reitti()
    created = await flights.create(db, settings, "KE17", date(2026, 12, 14), None, now=NOW)

    pushed = await flights.push(db, settings, created["id"], now=1_000)
    assert (pushed["state"], pushed["pushed_points"]) == ("pushed", 461)
    assert ingest.call_count == 1
    body = json.loads(ingest.calls.last.request.content)
    assert ingest.calls.last.request.url.params["token"] == "flight-token"
    assert len(body["locations"]) == 461
    assert {loc["properties"]["horizontal_accuracy"] for loc in body["locations"]} == {50, 100}

    with pytest.raises(FlightError) as early:
        await flights.commit(db, settings, created["id"], now=1_030)
    assert (early.value.status, early.value.reason) == (409, "too_soon")
    assert commit.call_count == 0

    committed = await flights.commit(db, settings, created["id"], now=1_060)
    assert committed["state"] == "committed"
    patch = json.loads(commit.calls.last.request.content)["editStore"]["patches"][0]
    s = committed["summary"]
    assert patch == {"seq": 0, "tStart": s["window_start"] * 1000, "tEnd": s["window_end"] * 1000, "deviceId": "2"}
    assert commit.calls.last.request.headers["X-API-Token"] == "flight-token"

    undone = await flights.undo(db, settings, created["id"])
    assert undone["state"] == "pushed"
    assert json.loads(commit.calls.last.request.content)["editStore"]["patches"][0]["deviceId"] == "1"
    assert commit.calls.last.request.headers["X-API-Token"] == "flight-token"


@respx.mock
async def test_failed_commit_job_keeps_state_and_records_error(db, settings, fake_aeroapi):
    mock_reitti(job_state={"done": True, "success": False, "state": "FAILED"})
    created = await flights.create(db, settings, "KE703", date(2026, 12, 14), None, now=NOW)
    await flights.push(db, settings, created["id"], now=0)

    with pytest.raises(FlightError) as e:
        await flights.commit(db, settings, created["id"], now=100)

    row = flights.get(db, created["id"])
    assert e.value.status == 502
    assert (row["state"], row["last_error_reason"]) == ("pushed", "rejected")


@respx.mock
async def test_delete_only_before_push(db, settings, fake_aeroapi):
    mock_reitti()
    review = await flights.create(db, settings, "KE703", date(2026, 12, 14), None, now=NOW)
    other = await flights.create(db, settings, "KE17", date(2026, 12, 14), None, now=NOW)
    await flights.push(db, settings, other["id"])

    assert flights.delete(db, review["id"]) == {"id": review["id"], "deleted": True}
    assert db.get_flight(review["id"]) is None
    with pytest.raises(FlightError) as e:
        flights.delete(db, other["id"])
    assert e.value.status == 409


async def test_map_html_embeds_stored_track_safely(db, settings, fake_aeroapi):
    created = await flights.create(db, settings, "KE17", date(2026, 12, 14), None, now=NOW)
    calls_before = list(fake_aeroapi)

    page = flights.map_html(db, created["id"])

    data = json.loads(page.split("const D = ", 1)[1].split(";\n", 1)[0])
    assert len(data["points"]) == 461
    assert data["gap"] == flights.MAP_GAP_SECONDS
    assert data["message"].startswith("KAL17 ICN→LAX")
    assert "<title>KAL17 ICN→LAX</title>" in page
    assert fake_aeroapi == calls_before  # drawn from the stored copy, no paid call

    db.update_flight(created["id"], lookup_json=db.get_flight(created["id"])["lookup_json"].replace('"ident": "KAL17"', '"ident": "</script>"'))
    data_line = flights.map_html(db, created["id"]).split("const D = ", 1)[1].split("\n", 1)[0]
    assert "</script>" not in data_line
    assert "<\\/script>" in data_line


async def test_map_needs_a_track(db, settings, fake_aeroapi):
    pending = await flights.create(db, settings, "KE703", date(2026, 12, 14), time(18, 0), now=NOW)
    with pytest.raises(FlightError) as e:
        flights.map_html(db, pending["id"])
    assert (e.value.status, e.value.reason) == (409, "no_track")
