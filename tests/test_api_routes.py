import sqlite3
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api import router
from app.db import ROUTE_OPTIONS_CACHE_FORMAT_VERSION, Database
from app.models import ArrivingTrain, Itinerary, LegStation, OnboardTrain, Station, SubwayLeg
from app.stations import StationRegistry
from app.subway_feed import StationSnapshot, SubwayApiError, TrainEntry
from app.tmap import TmapError, TmapNoRouteError, TmapRouteSearchResult, reverse_itinerary


def make_itinerary(route: str = "수도권2호선") -> Itinerary:
    return Itinerary(
        total_time=660,
        transfer_count=0,
        total_walk_time=0,
        fare=1400,
        legs=[
            SubwayLeg(
                route=route,
                line_key="2호선",
                section_time=660,
                start_name="강남",
                end_name="사당",
                stations=[
                    LegStation(index=0, name="강남", lat=37.4980, lon=127.0277),
                    LegStation(index=1, name="사당", lat=37.4766, lon=126.9816),
                ],
                shape=[[37.4980, 127.0277], [37.4766, 126.9816]],
            )
        ],
        summary=[f"🚇 {route}: 강남 → 사당"],
    )


def make_app(db: Database) -> FastAPI:
    app = FastAPI()
    app.state.settings = SimpleNamespace(tmap_app_key="key")
    app.state.manager = SimpleNamespace(db=db)
    app.state.stations = StationRegistry(
        [
            Station(station_id="gangnam-2", name="강남", line="2호선", lat=37.4980, lon=127.0277),
            Station(station_id="gangnam-shin", name="강남", line="신분당선", lat=37.4979, lon=127.0280),
            Station(station_id="sadang-2", name="사당", line="2호선", lat=37.4766, lon=126.9816),
            Station(station_id="sadang-4", name="사당", line="4호선", lat=37.4768, lon=126.9817),
        ]
    )
    app.include_router(router)
    return app


def test_notification_config_reports_only_public_state_when_server_is_disabled(tmp_path):
    app = make_app(Database(tmp_path / "tracker.db"))
    app.state.settings = SimpleNamespace(
        web_push_enabled=False,
        web_push_vapid_public_key="public-key-that-must-not-be-returned-while-disabled",
        web_push_vapid_private_key="private-key",
        web_push_vapid_subject="mailto:notifications@example.com",
    )

    response = TestClient(app).get("/api/notifications/config")

    assert response.status_code == 200
    assert response.json() == {"enabled": False, "public_key": None}
    assert "private-key" not in response.text


def test_notification_config_returns_only_the_configured_public_key(tmp_path):
    app = make_app(Database(tmp_path / "tracker.db"))
    app.state.settings = SimpleNamespace(
        web_push_enabled=True,
        web_push_vapid_public_key="public-key",
        web_push_vapid_private_key="private-key",
        web_push_vapid_subject="mailto:notifications@example.com",
    )

    response = TestClient(app).get("/api/notifications/config")

    assert response.status_code == 200
    assert response.json() == {"enabled": True, "public_key": "public-key"}
    assert "private-key" not in response.text


def test_notification_subscription_validates_upserts_reports_opaque_status_and_deletes(tmp_path):
    db = Database(tmp_path / "tracker.db")
    app = make_app(db)
    app.state.settings = SimpleNamespace(
        web_push_enabled=True,
        web_push_vapid_public_key="public-key",
        web_push_vapid_private_key="private-key",
        web_push_vapid_subject="mailto:notifications@example.com",
    )
    client = TestClient(app)
    endpoint = "https://push.example/subscription"

    missing_keys = client.post("/api/notifications/subscription", json={"endpoint": endpoint})
    missing_auth = client.post(
        "/api/notifications/subscription",
        json={"endpoint": endpoint, "keys": {"p256dh": "first-p256dh"}},
    )
    initial_status = client.get("/api/notifications/subscription")
    registered = client.post(
        "/api/notifications/subscription",
        json={"endpoint": endpoint, "keys": {"p256dh": "first-p256dh", "auth": "first-auth"}},
    )
    refreshed = client.post(
        "/api/notifications/subscription",
        json={"endpoint": endpoint, "keys": {"p256dh": "next-p256dh", "auth": "next-auth"}},
    )
    subscribed_status = client.get("/api/notifications/subscription")
    stored = [dict(row) for row in db.list_push_subscriptions()]
    invalid_delete = client.request("DELETE", "/api/notifications/subscription", json={})
    deleted = client.request(
        "DELETE", "/api/notifications/subscription", json={"endpoint": endpoint}
    )
    final_status = client.get("/api/notifications/subscription")

    assert missing_keys.status_code == 422
    assert missing_auth.status_code == 422
    assert initial_status.json() == {"enabled": False}
    assert registered.status_code == 200
    assert registered.json() == {"enabled": True}
    assert refreshed.status_code == 200
    assert refreshed.json() == {"enabled": True}
    assert subscribed_status.json() == {"enabled": True}
    assert invalid_delete.status_code == 422
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True}
    assert final_status.json() == {"enabled": False}
    assert stored == [
        {"endpoint": endpoint, "p256dh": "next-p256dh", "auth": "next-auth"}
    ]
    assert db.list_push_subscriptions() == []
    for response in (initial_status, registered, refreshed, subscribed_status, final_status):
        assert set(response.json()) == {"enabled"}
        assert endpoint not in response.text
        assert "p256dh" not in response.text
        assert "auth" not in response.text


def test_notification_subscription_registration_returns_409_when_server_is_disabled(tmp_path):
    db = Database(tmp_path / "tracker.db")
    app = make_app(db)
    app.state.settings = SimpleNamespace(
        web_push_enabled=False,
        web_push_vapid_public_key="",
        web_push_vapid_private_key="private-key",
        web_push_vapid_subject="mailto:notifications@example.com",
    )

    response = TestClient(app).post(
        "/api/notifications/subscription",
        json={
            "endpoint": "https://push.example/subscription",
            "keys": {"p256dh": "p256dh", "auth": "auth"},
        },
    )

    assert response.status_code == 409
    assert response.json() == {"detail": "web push is disabled"}
    assert db.list_push_subscriptions() == []


def test_routes_reuses_cache_for_same_station_names_and_lines(tmp_path, monkeypatch):
    db = Database(tmp_path / "tracker.db")
    app = make_app(db)
    calls = []

    async def fake_search_routes_with_raw_response(app_key, start_lon, start_lat, end_lon, end_lat):
        calls.append((start_lon, start_lat, end_lon, end_lat))
        return TmapRouteSearchResult(
            itineraries=[make_itinerary(route=f"수도권2호선-{len(calls)}")],
            raw_response_json=f'{{"call":{len(calls)}}}',
        )

    monkeypatch.setattr("app.api.search_routes_with_raw_response", fake_search_routes_with_raw_response)
    client = TestClient(app)

    first = client.post(
        "/api/routes",
        json={"start": "강남", "end": "사당", "start_id": "gangnam-2", "end_id": "sadang-2"},
    )
    second = client.post(
        "/api/routes",
        json={"start": "강남", "end": "사당", "start_id": "gangnam-2", "end_id": "sadang-2"},
    )
    different_line = client.post(
        "/api/routes",
        json={"start": "강남", "end": "사당", "start_id": "gangnam-shin", "end_id": "sadang-2"},
    )

    assert first.status_code == 200
    assert second.status_code == 200
    assert different_line.status_code == 200
    assert len(calls) == 2
    assert first.json() == second.json()
    assert different_line.json()[0]["summary"] == ["🚇 수도권2호선-2: 강남 → 사당"]
    cached_raw = db.conn.execute(
        "SELECT raw_response_json FROM route_options_cache "
        "WHERE start_name = ? AND start_line = ? AND end_name = ? AND end_line = ?",
        ("강남", "2호선", "사당", "2호선"),
    ).fetchone()["raw_response_json"]
    assert cached_raw == '{"call":1}'


def test_routes_appends_reversed_itinerary_to_a_fresh_tmap_search(tmp_path, monkeypatch):
    db = Database(tmp_path / "tracker.db")
    app = make_app(db)
    # a real 사당->강남 search result, cached under the opposite direction
    db.cache_route_options("사당", "2호선", "강남", "2호선", [reverse_itinerary(make_itinerary())])

    async def fake_search_routes_with_raw_response(app_key, start_lon, start_lat, end_lon, end_lat):
        return TmapRouteSearchResult(
            itineraries=[make_itinerary(route="수도권2호선-fresh")],
            raw_response_json='{"call":1}',
        )

    monkeypatch.setattr("app.api.search_routes_with_raw_response", fake_search_routes_with_raw_response)
    client = TestClient(app)

    response = client.post(
        "/api/routes",
        json={"start": "강남", "end": "사당", "start_id": "gangnam-2", "end_id": "sadang-2"},
    )

    assert response.status_code == 200
    body = response.json()
    assert len(body) == 2
    assert body[0]["is_reversed"] is False
    assert body[0]["summary"] == ["🚇 수도권2호선-fresh: 강남 → 사당"]
    assert body[1]["is_reversed"] is True
    assert body[1]["legs"][0]["start_name"] == "강남"
    assert body[1]["legs"][0]["end_name"] == "사당"
    assert [s["name"] for s in body[1]["legs"][0]["stations"]] == ["강남", "사당"]

    # the forward cache now holds the genuine fetched result, not the reversed one
    forward_cached = db.get_cached_route_options("강남", "2호선", "사당", "2호선")
    assert len(forward_cached) == 1
    assert forward_cached[0].is_reversed is False


def test_routes_appends_only_new_reversed_itineraries_to_an_existing_forward_cache_hit(tmp_path, monkeypatch):
    db = Database(tmp_path / "tracker.db")
    app = make_app(db)
    db.cache_route_options("강남", "2호선", "사당", "2호선", [make_itinerary()])
    # one trip the forward search already has, and one it doesn't
    db.cache_route_options(
        "사당", "2호선", "강남", "2호선",
        [reverse_itinerary(make_itinerary()), reverse_itinerary(make_itinerary(route="수도권2호선-other"))],
    )

    async def fail_if_called(*args, **kwargs):
        raise AssertionError("Tmap should not be called on a forward cache hit")

    monkeypatch.setattr("app.api.search_routes_with_raw_response", fail_if_called)
    client = TestClient(app)

    response = client.post(
        "/api/routes",
        json={"start": "강남", "end": "사당", "start_id": "gangnam-2", "end_id": "sadang-2"},
    )

    assert response.status_code == 200
    body = response.json()
    assert len(body) == 2
    assert body[0]["is_reversed"] is False
    assert body[1]["is_reversed"] is True
    assert body[1]["legs"][0]["route"] == "수도권2호선-other"


def test_cache_route_options_stores_raw_tmap_response(tmp_path):
    db = Database(tmp_path / "tracker.db")
    raw_response = '{"metaData":{"plan":{"itineraries":[]}}}'

    db.cache_route_options(
        "강남",
        "2호선",
        "사당",
        "2호선",
        [make_itinerary()],
        raw_tmap_response=raw_response,
    )

    row = db.conn.execute(
        "SELECT raw_response_json FROM route_options_cache "
        "WHERE start_name = ? AND start_line = ? AND end_name = ? AND end_line = ?",
        ("강남", "2호선", "사당", "2호선"),
    ).fetchone()
    assert row["raw_response_json"] == raw_response


def test_database_migrates_existing_route_cache_to_raw_response_column(tmp_path):
    path = tmp_path / "tracker.db"
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE route_options_cache (
            start_name TEXT NOT NULL,
            start_line TEXT NOT NULL,
            end_name TEXT NOT NULL,
            end_line TEXT NOT NULL,
            itineraries_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (start_name, start_line, end_name, end_line)
        );
        """
    )
    conn.close()

    db = Database(path)

    columns = {row["name"] for row in db.conn.execute("PRAGMA table_info(route_options_cache)")}
    assert "raw_response_json" in columns


def test_database_clears_stale_route_cache_when_cache_format_version_changes(tmp_path):
    path = tmp_path / "tracker.db"
    db = Database(path)
    db.cache_route_options("강남", "2호선", "사당", "2호선", [make_itinerary()])
    db.conn.execute("DELETE FROM app_meta WHERE key = 'route_options_cache_format_version'")
    db.conn.commit()
    db.conn.close()

    migrated = Database(path)

    assert migrated.get_cached_route_options("강남", "2호선", "사당", "2호선") is None
    version = migrated.conn.execute(
        "SELECT value FROM app_meta WHERE key = 'route_options_cache_format_version'"
    ).fetchone()["value"]
    assert version == ROUTE_OPTIONS_CACHE_FORMAT_VERSION


class FakeFeedManager:
    """Journey manager stand-in that serves one prepared line snapshot."""

    def __init__(self, leg, snapshot=None, error=None):
        self.active = SimpleNamespace(leg=leg)
        self.snapshot = [] if snapshot is None else snapshot
        self.error = error
        self.snapshot_calls: list[float] = []
        self.boarded: list = []
        self.retroactive: list = []

    def track_between(self, line_key, a, b):
        return [a, b]

    async def leg_snapshot(self, max_age):
        self.snapshot_calls.append(max_age)
        if self.error is not None:
            raise self.error
        return self.snapshot

    async def board(self, train_no):
        self.boarded.append(train_no)

    async def begin_realtime_tracking_from_onboard(self, onboard):
        self.retroactive.append(onboard)


def make_feed_app(tmp_path, manager) -> FastAPI:
    app = make_app(Database(tmp_path / "tracker.db"))
    app.state.manager = manager
    app.state.settings = SimpleNamespace(tmap_app_key="key", subway_api_url="http://subway.test")
    return app


def make_arrival(train_no: str = "approaching") -> ArrivingTrain:
    return ArrivingTrain(
        train_no=train_no, line_name="2호선", terminus="사당",
        direction_label="사당행", eta_seconds=0, arrival_msg="운행 중",
        stations_away=1, stations_away_estimated=False,
        matches_direction=True, is_express=False,
    )


def test_board_rechecks_that_selected_train_is_still_approaching(tmp_path, monkeypatch):
    manager = FakeFeedManager(make_itinerary().legs[0])

    def unexpected_onboard(*args, **kwargs):
        raise AssertionError("ordinary boarding must not use onboard candidates")

    monkeypatch.setattr("app.api.arrivals_from_snapshot", lambda snapshot, leg: [make_arrival()])
    monkeypatch.setattr("app.api.onboard_candidates_from_snapshot", unexpected_onboard)
    client = TestClient(make_feed_app(tmp_path, manager))

    stale = client.post("/api/journeys/current/board", json={"train_no": "departed"})
    current = client.post(
        "/api/journeys/current/board",
        json={"train_no": "approaching", "retroactive": False},
    )

    assert stale.status_code == 409
    assert current.status_code == 200
    assert manager.boarded == ["approaching"]
    assert manager.snapshot_calls == [0, 0]


def test_arrivals_on_uncovered_leg_returns_both_empty_train_lists(tmp_path):
    db = Database(tmp_path / "tracker.db")
    app = make_app(db)
    uncovered_leg = make_itinerary().legs[0].model_copy(update={"line_key": None})
    app.state.manager = SimpleNamespace(active=SimpleNamespace(leg=uncovered_leg))
    app.state.settings = SimpleNamespace(tmap_app_key="key")

    response = TestClient(app).get("/api/journeys/current/arrivals")

    assert response.status_code == 200
    assert response.json() == {"covered": False, "trains": [], "already_onboard": [], "before": []}


def make_onboard_train(train_no: str = "onboard") -> OnboardTrain:
    return OnboardTrain(
        train_no=train_no,
        line_name="2호선",
        terminus="사당",
        direction_label="사당 방면",
        station_name="강남",
        station_index=0,
        status="departed",
        observed_at=1_000,
        matches_direction=True,
        is_express=False,
    )


def test_arrivals_returns_stable_arrival_and_onboard_candidate_lists(tmp_path, monkeypatch):
    leg = make_itinerary().legs[0]
    manager = FakeFeedManager(leg, snapshot=["one-snapshot"])
    arrival = make_arrival()
    candidate = make_onboard_train()
    derived_from = []

    def fake_arrivals(snapshot, current_leg):
        derived_from.append(("arrivals", snapshot, current_leg))
        return [arrival]

    def fake_onboard(snapshot, current_leg, *, now):
        derived_from.append(("onboard", snapshot, current_leg, now))
        return [candidate]

    def fake_context(snapshot, current_leg, window):
        derived_from.append(("context", snapshot, current_leg, window))
        return ["역삼", "사당"]

    monkeypatch.setattr("app.api.arrivals_from_snapshot", fake_arrivals)
    monkeypatch.setattr("app.api.onboard_candidates_from_snapshot", fake_onboard)
    monkeypatch.setattr("app.api.boarding_context_from_snapshot", fake_context)
    monkeypatch.setattr("app.api.time.time", lambda: 1_234)

    response = TestClient(make_feed_app(tmp_path, manager)).get("/api/journeys/current/arrivals")

    assert response.status_code == 200
    assert response.json() == {
        "covered": True,
        "trains": [arrival.model_dump()],
        "already_onboard": [candidate.model_dump()],
        "before": [
            {"name": "역삼", "lat": None, "lon": None, "track": ["역삼", "사당"]},
            {"name": "사당", "lat": 37.4766, "lon": 126.9816, "track": ["사당", leg.start_name]},
        ],
    }
    # one feed fetch per picker refresh; all three lists come from that snapshot
    assert manager.snapshot_calls == [10]
    assert derived_from == [
        ("arrivals", ["one-snapshot"], leg),
        ("context", ["one-snapshot"], leg, 3),
        ("onboard", ["one-snapshot"], leg, 1_234),
    ]


def _line_4_app(tmp_path, train_at: str) -> FastAPI:
    """Stops S0..S7 then 사당; one train running toward 사당 from `train_at`."""
    snapshot = [
        StationSnapshot(
            name=name, up=[],
            dn=[TrainEntry("도착", "일반", "사당", "1")] if name == train_at else [],
        )
        for name in [*(f"S{i}" for i in range(6)), "강남", "S7", "사당"]
    ]
    leg = SubwayLeg(
        route="수도권4호선", line_key="4호선", section_time=60, start_name="S7", end_name="사당",
        stations=[
            LegStation(index=0, name="S7", lat=37.4, lon=127.0),
            LegStation(index=1, name="사당", lat=37.4768, lon=126.9817),
        ],
    )
    return make_feed_app(tmp_path, FakeFeedManager(leg, snapshot=snapshot))


def test_arrivals_response_includes_coordinates_of_earlier_stops(tmp_path):
    def before(train_at):
        body = TestClient(_line_4_app(tmp_path, train_at)).get("/api/journeys/current/arrivals").json()
        return body["before"]

    near = before("강남")
    assert near[-1] == {"name": "강남", "lat": 37.4980, "lon": 127.0277, "track": ["강남", "S7"]}
    assert near[0] == {"name": "S4", "lat": None, "lon": None, "track": ["S4", "S5"]}
    assert [stop["name"] for stop in near] == ["S4", "S5", "강남"]

    # one stop beyond the farthest approaching train, or the end of the line
    assert [stop["name"] for stop in before("S3")] == ["S2", "S3", "S4", "S5", "강남"]
    far = before("S0")
    assert far[0]["name"] == "S0" and len(far) == 7


def test_arrivals_returns_502_when_feed_fails(tmp_path):
    manager = FakeFeedManager(make_itinerary().legs[0], error=SubwayApiError("feed unavailable"))

    response = TestClient(make_feed_app(tmp_path, manager)).get("/api/journeys/current/arrivals")

    assert response.status_code == 502


def test_retroactive_board_still_fails_when_onboard_lookup_fails(tmp_path):
    manager = FakeFeedManager(make_itinerary().legs[0], error=SubwayApiError("onboard feed unavailable"))

    response = TestClient(make_feed_app(tmp_path, manager)).post(
        "/api/journeys/current/board",
        json={"train_no": "onboard", "retroactive": True},
    )

    assert response.status_code == 502
    assert manager.retroactive == []


def test_retroactive_board_uses_fresh_onboard_candidate_not_arrival_card(tmp_path, monkeypatch):
    manager = FakeFeedManager(make_itinerary().legs[0])
    candidate = make_onboard_train("fresh-onboard")
    monkeypatch.setattr("app.api.onboard_candidates_from_snapshot", lambda snapshot, leg, *, now: [candidate])

    response = TestClient(make_feed_app(tmp_path, manager)).post(
        "/api/journeys/current/board",
        json={"train_no": candidate.train_no, "retroactive": True},
    )

    assert response.status_code == 200
    assert (manager.boarded, manager.retroactive) == ([], [candidate])
    assert manager.snapshot_calls == [0]


def test_retroactive_board_rejects_candidate_that_disappeared_since_listing(tmp_path, monkeypatch):
    manager = FakeFeedManager(make_itinerary().legs[0])
    candidate = make_onboard_train("moved-on")
    arrival_card = make_arrival(candidate.train_no)
    onboard_calls = []

    def fake_onboard(snapshot, leg, *, now):
        onboard_calls.append(now)
        return [candidate] if len(onboard_calls) == 1 else []

    monkeypatch.setattr("app.api.arrivals_from_snapshot", lambda snapshot, leg: [arrival_card])
    monkeypatch.setattr("app.api.onboard_candidates_from_snapshot", fake_onboard)
    monkeypatch.setattr("app.api.boarding_context_from_snapshot", lambda snapshot, leg, window: [])
    client = TestClient(make_feed_app(tmp_path, manager))

    listing = client.get("/api/journeys/current/arrivals")
    stale = client.post(
        "/api/journeys/current/board",
        json={"train_no": candidate.train_no, "retroactive": True},
    )

    assert listing.status_code == 200
    assert listing.json()["trains"] == [arrival_card.model_dump()]
    assert listing.json()["already_onboard"] == [candidate.model_dump()]
    assert stale.status_code == 409
    assert len(onboard_calls) == 2
    assert manager.retroactive == []
    assert manager.snapshot_calls == [10, 0]


def make_history_itinerary(
    start_name: str,
    start_line: str,
    end_name: str,
    end_line: str,
    *,
    transfer_name: str | None = None,
) -> Itinerary:
    def leg(start: str, line: str, end: str) -> SubwayLeg:
        return SubwayLeg(
            route=f"수도권{line}",
            line_key=line,
            section_time=300,
            start_name=start,
            end_name=end,
            stations=[
                LegStation(index=0, name=start, lat=37.0, lon=127.0),
                LegStation(index=1, name=end, lat=37.1, lon=127.1),
            ],
        )

    legs = [leg(start_name, start_line, transfer_name or end_name)]
    if transfer_name:
        legs.append(leg(transfer_name, end_line, end_name))
    return Itinerary(
        total_time=600,
        transfer_count=int(transfer_name is not None),
        total_walk_time=0,
        fare=1400,
        legs=legs,
        summary=[],
    )


def test_route_history_uses_persisted_journeys_and_resolves_station_endpoints(tmp_path):
    db = Database(tmp_path / "tracker.db")
    routes = [
        ("강남", "2호선", "사당", "4호선"),
        ("B출발", "B선", "B도착", "B선"),
        ("C출발", "C선", "C도착", "C선"),
        ("D출발", "D선", "D도착", "D선"),
        ("E출발", "E선", "E도착", "E선"),
        ("F출발", "F선", "F도착", "F선"),
        ("G출발", "G선", "G도착", "G선"),
        ("H출발", "H선", "H도착", "H선"),
    ]
    stations = []
    for index, (start_name, start_line, end_name, end_line) in enumerate(routes):
        stations.extend(
            [
                Station(
                    station_id=f"start-{index}",
                    name=start_name,
                    line=start_line,
                    lat=37.0 + index,
                    lon=127.0 + index,
                ),
                Station(
                    station_id=f"end-{index}",
                    name=end_name,
                    line=end_line,
                    lat=37.5 + index,
                    lon=127.5 + index,
                ),
            ]
        )
    app = make_app(db)
    app.state.stations = StationRegistry(stations)

    def persist(itinerary: Itinerary, *, created_at: int, state: str) -> None:
        journey_id = db.create_journey(itinerary, state)
        db.update_journey(journey_id, created_at=created_at)

    # This transferred route proves the response uses the first and final
    # subway legs rather than the intermediate transfer station/line.
    first_route = make_history_itinerary(*routes[0], transfer_name="환승")
    persist(first_route, created_at=100, state="awaiting_board")
    persist(first_route, created_at=106, state="completed")
    persist(first_route, created_at=110, state="cancelled")
    for route, created_at, state in zip(
        routes[1:],
        [109, 109, 107, 105, 104, 103, 111],
        [
            "on_train",
            "pushing",
            "push_failed",
            "completed",
            "cancelled",
            "awaiting_board",
            "completed",
        ],
        strict=True,
    ):
        persist(make_history_itinerary(*route), created_at=created_at, state=state)

    # Bad persisted records must not prevent valid history from being served.
    persist(
        make_history_itinerary("없는출발", "없는선", "없는도착", "없는선"),
        created_at=120,
        state="completed",
    )
    persist(
        Itinerary(
            total_time=0,
            transfer_count=0,
            total_walk_time=0,
            fare=None,
            legs=[],
            summary=[],
        ),
        created_at=119,
        state="completed",
    )
    db.conn.execute(
        "INSERT INTO journeys (created_at, state, itinerary_json) VALUES (?, ?, ?)",
        (121, "completed", "not valid JSON"),
    )
    db.conn.commit()

    response = TestClient(app).get("/api/routes/history")

    assert response.status_code == 200
    payload = response.json()
    items = [
        {
            "start": stations[index * 2].model_dump(),
            "end": stations[index * 2 + 1].model_dump(),
        }
        for index in range(len(routes))
    ]
    # A is most-used. H is the newest tied route; C and B have the same
    # timestamp, so C wins the deterministic newer-id tie-break.
    assert payload == {
        "most_used": [items[index] for index in [0, 7, 2, 1, 3]],
        "recent": [items[index] for index in [7, 0, 2, 1, 3]],
    }
    assert [item["start"]["name"] for item in payload["recent"]] == [
        routes[index][0] for index in [7, 0, 2, 1, 3]
    ]
    assert payload["recent"][1]["start"] == {
        "station_id": "start-0",
        "name": "강남",
        "line": "2호선",
        "lat": 37.0,
        "lon": 127.0,
    }
    assert payload["recent"][1]["end"]["line"] == "4호선"

VIA_STATIONS = [
    Station(station_id="gangnam-2", name="강남", line="2호선", lat=37.10, lon=127.0),
    Station(station_id="konkuk-2", name="건대입구", line="2호선", lat=37.20, lon=127.0),
    Station(station_id="konkuk-7", name="건대입구", line="7호선", lat=37.21, lon=127.0),
    Station(station_id="jamsil-2", name="잠실", line="2호선", lat=37.30, lon=127.0),
    Station(station_id="sadang-2", name="사당", line="2호선", lat=37.40, lon=127.0),
]
NAME_BY_LAT = {s.lat: s.name for s in VIA_STATIONS}


def via_leg(route, start, end, section_time, mode="SUBWAY"):
    return SubwayLeg(
        route=route,
        line_key=None,
        mode=mode,
        section_time=section_time,
        start_name=start,
        end_name=end,
        stations=[
            LegStation(index=0, name=start, lat=37.0, lon=127.0),
            LegStation(index=1, name=end, lat=37.1, lon=127.0),
        ],
    )


def via_trip(route, start, end, section_time, walk=0, mode="SUBWAY"):
    return Itinerary(
        total_time=section_time + walk,
        transfer_count=0,
        total_walk_time=walk,
        fare=1400,
        legs=[via_leg(route, start, end, section_time, mode)],
        summary=[],
    )


def make_via_client(tmp_path, monkeypatch, segments):
    """segments: {(from_name, to_name): list[Itinerary] | Exception}"""
    db = Database(tmp_path / "tracker.db")
    app = make_app(db)
    app.state.stations = StationRegistry(VIA_STATIONS)
    calls = []

    async def fake_search(app_key, start_lon, start_lat, end_lon, end_lat):
        key = (NAME_BY_LAT[start_lat], NAME_BY_LAT[end_lat])
        calls.append(key)
        result = segments[key]
        if isinstance(result, Exception):
            raise result
        return TmapRouteSearchResult(itineraries=result, raw_response_json="{}")

    monkeypatch.setattr("app.api.search_routes_with_raw_response", fake_search)
    return TestClient(app), db, calls


def test_routes_joins_segments_through_one_via_fastest_first(tmp_path, monkeypatch):
    client, db, calls = make_via_client(tmp_path, monkeypatch, {
        ("강남", "건대입구"): [
            via_trip("수도권7호선", "강남", "건대입구", 1500),
            via_trip("수도권2호선", "강남", "건대입구", 1300),
        ],
        ("건대입구", "잠실"): [
            via_trip("수도권2호선", "건대입구", "잠실", 480),
            via_trip("2415", "건대입구", "잠실", 900, mode="BUS"),
        ],
    })

    response = client.post("/api/routes", json={
        "start": "강남", "start_id": "gangnam-2",
        "end": "잠실", "end_id": "jamsil-2",
        "vias": [{"name": "건대입구", "station_id": "konkuk-2"}],
    })

    assert response.status_code == 200
    body = response.json()
    assert [it["total_time"] for it in body] == [1780, 1980]  # bus combos dropped
    assert len(body[0]["legs"]) == 2  # never merged at the via: rider re-boards
    assert all(it["fare"] is None and it["is_reversed"] is False for it in body)
    assert sorted(calls) == [("강남", "건대입구"), ("건대입구", "잠실")]
    assert db.get_cached_route_options("강남", "2호선", "건대입구", "2호선") is not None
    assert db.get_cached_route_options("건대입구", "2호선", "잠실", "2호선") is not None


def test_routes_via_dedupes_same_leg_sequence_and_caps_at_ten(tmp_path, monkeypatch):
    client, _, _ = make_via_client(tmp_path, monkeypatch, {
        ("강남", "건대입구"): [
            via_trip("7-slow", "강남", "건대입구", 600, walk=300),
            *(via_trip(f"A{i}", "강남", "건대입구", 600 + i) for i in range(4)),
            via_trip("7-slow", "강남", "건대입구", 600, walk=0),
        ],
        ("건대입구", "잠실"): [via_trip(f"B{i}", "건대입구", "잠실", 300 + i) for i in range(4)],
    })

    body = client.post("/api/routes", json={
        "start": "강남", "end": "잠실", "vias": [{"name": "건대입구"}],
    }).json()

    assert len(body) == 10
    times = [it["total_time"] for it in body]
    assert times == sorted(times)
    sequences = [tuple(leg["route"] for leg in it["legs"]) for it in body]
    assert len(set(sequences)) == 10
    slow = [it for it in body if it["legs"][0]["route"] == "7-slow"]
    assert all(it["total_walk_time"] == 0 for it in slow)  # faster duplicate kept


def test_routes_with_two_vias_resolves_names_and_chains_three_segments(tmp_path, monkeypatch):
    client, _, calls = make_via_client(tmp_path, monkeypatch, {
        ("강남", "건대입구"): [via_trip("L1", "강남", "건대입구", 100)],
        ("건대입구", "잠실"): [via_trip("L2", "건대입구", "잠실", 200)],
        ("잠실", "사당"): [via_trip("L3", "잠실", "사당", 300)],
    })

    body = client.post("/api/routes", json={
        "start": "강남", "end": "사당",
        "vias": [{"name": "건대입구"}, {"name": "잠실"}],
    }).json()

    assert len(calls) == 3
    assert [leg["route"] for leg in body[0]["legs"]] == ["L1", "L2", "L3"]
    assert body[0]["transfer_count"] == 2
    assert body[0]["total_time"] == 600


def test_routes_ignores_blank_vias(tmp_path, monkeypatch):
    client, _, calls = make_via_client(tmp_path, monkeypatch, {
        ("강남", "잠실"): [via_trip("수도권2호선", "강남", "잠실", 900)],
    })

    response = client.post("/api/routes", json={
        "start": "강남", "end": "잠실", "vias": [{"name": "  "}],
    })

    assert response.status_code == 200
    assert calls == [("강남", "잠실")]
    assert response.json()[0]["fare"] == 1400  # plain search, not joined


def test_routes_rejects_more_than_three_vias(tmp_path, monkeypatch):
    client, _, calls = make_via_client(tmp_path, monkeypatch, {})

    response = client.post("/api/routes", json={
        "start": "강남", "end": "사당",
        "vias": [{"name": "건대입구"}, {"name": "잠실"}, {"name": "건대입구"}, {"name": "잠실"}],
    })

    assert response.status_code == 400
    assert calls == []


def test_routes_rejects_consecutive_identical_stops(tmp_path, monkeypatch):
    client, _, calls = make_via_client(tmp_path, monkeypatch, {})

    response = client.post("/api/routes", json={
        "start": "강남", "end": "잠실", "vias": [{"name": "강남"}],
    })

    assert response.status_code == 400
    assert calls == []


def test_routes_via_404_names_the_empty_segment(tmp_path, monkeypatch):
    client, _, _ = make_via_client(tmp_path, monkeypatch, {
        ("강남", "건대입구"): [via_trip("L1", "강남", "건대입구", 100)],
        ("건대입구", "잠실"): [],
    })

    response = client.post("/api/routes", json={
        "start": "강남", "end": "잠실", "vias": [{"name": "건대입구"}],
    })

    assert response.status_code == 404
    assert response.json()["detail"] == "건대입구 → 잠실 구간 경로를 찾지 못했어요."


def test_routes_via_502_when_any_segment_fails(tmp_path, monkeypatch):
    client, _, _ = make_via_client(tmp_path, monkeypatch, {
        ("강남", "건대입구"): [via_trip("L1", "강남", "건대입구", 100)],
        ("건대입구", "잠실"): TmapError("Tmap: boom"),
    })

    response = client.post("/api/routes", json={
        "start": "강남", "end": "잠실", "vias": [{"name": "건대입구"}],
    })

    assert response.status_code == 502


def test_routes_via_404_when_tmap_finds_no_route_for_a_short_hop(tmp_path, monkeypatch):
    client, _, _ = make_via_client(tmp_path, monkeypatch, {
        ("강남", "건대입구"): TmapNoRouteError("Tmap: 출발지/도착지 간 거리가 가까워서 탐색된 결과 없음"),
        ("건대입구", "잠실"): [via_trip("L2", "건대입구", "잠실", 100)],
    })

    response = client.post("/api/routes", json={
        "start": "강남", "end": "잠실", "vias": [{"name": "건대입구"}],
    })

    assert response.status_code == 404
    assert response.json()["detail"] == "강남 → 건대입구 구간 경로를 찾지 못했어요."


def test_routes_via_fetches_segments_one_at_a_time(tmp_path, monkeypatch):
    # Tmap throttles bursts (HTTP 429), so hops must not be fetched concurrently.
    import asyncio

    client, _, _ = make_via_client(tmp_path, monkeypatch, {})
    in_flight = 0
    peak = 0

    async def fake_search(app_key, start_lon, start_lat, end_lon, end_lat):
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        await asyncio.sleep(0.01)
        in_flight -= 1
        a, b = NAME_BY_LAT[start_lat], NAME_BY_LAT[end_lat]
        return TmapRouteSearchResult(itineraries=[via_trip(f"{a}-{b}", a, b, 100)], raw_response_json="{}")

    monkeypatch.setattr("app.api.search_routes_with_raw_response", fake_search)

    response = client.post("/api/routes", json={
        "start": "강남", "end": "사당", "vias": [{"name": "건대입구"}, {"name": "잠실"}],
    })

    assert response.status_code == 200
    assert peak == 1


def test_routes_drops_bus_itineraries_but_caches_the_full_tmap_answer(tmp_path, monkeypatch):
    client, db, _ = make_via_client(tmp_path, monkeypatch, {
        ("강남", "잠실"): [
            via_trip("2000", "강남", "잠실", 600, mode="BUS"),
            via_trip("수도권2호선", "강남", "잠실", 900),
            via_trip("G", "강남", "잠실", 700, mode="EXPRESSBUS"),
        ],
    })

    body = client.post("/api/routes", json={"start": "강남", "end": "잠실"}).json()

    assert [it["legs"][0]["route"] for it in body] == ["수도권2호선"]
    assert len(db.get_cached_route_options("강남", "2호선", "잠실", "2호선")) == 3


def test_routes_via_404_when_a_hop_has_only_bus_routes(tmp_path, monkeypatch):
    client, _, _ = make_via_client(tmp_path, monkeypatch, {
        ("강남", "건대입구"): [via_trip("L1", "강남", "건대입구", 100)],
        ("건대입구", "잠실"): [via_trip("2415", "건대입구", "잠실", 900, mode="BUS")],
    })

    response = client.post("/api/routes", json={
        "start": "강남", "end": "잠실", "vias": [{"name": "건대입구"}],
    })

    assert response.status_code == 404
    assert response.json()["detail"] == "건대입구 → 잠실 구간 경로를 찾지 못했어요."


def test_flight_routes_return_503_when_not_configured(tmp_path):
    app = make_app(Database(tmp_path / "tracker.db"))
    app.state.settings = SimpleNamespace(flights_enabled=False)
    client = TestClient(app)

    for method, path in [
        ("post", "/api/flights"),
        ("get", "/api/flights"),
        ("get", "/api/flights/1"),
        ("get", "/api/flights/1/map"),
        ("post", "/api/flights/1/push"),
        ("post", "/api/flights/1/commit"),
        ("post", "/api/flights/1/undo"),
        ("delete", "/api/flights/1"),
    ]:
        resp = client.request(method, path, json={"number": "KE17", "date": "2026-12-14"})
        assert resp.status_code == 503, path
        assert resp.json()["detail"]["reason"] == "disabled"


def test_flight_routes_call_service_and_map_errors(tmp_path, monkeypatch):
    from app import flights

    app = make_app(Database(tmp_path / "tracker.db"))
    app.state.settings = SimpleNamespace(flights_enabled=True)
    seen = {}

    async def fake_create(db, settings, number, day, at):
        seen["args"] = (number, day.isoformat(), at)
        return {"id": 1, "state": "review", "message": "ok"}

    async def fake_commit(db, settings, flight_id):
        raise flights.FlightError(409, "too_soon", "try again in 30 s")

    monkeypatch.setattr(flights, "create", fake_create)
    monkeypatch.setattr(flights, "commit", fake_commit)
    client = TestClient(app)

    created = client.post("/api/flights", json={"number": "KE17", "date": "2026-12-14", "time": "14:30"})
    assert created.status_code == 200
    assert created.json()["state"] == "review"
    assert seen["args"][:2] == ("KE17", "2026-12-14")

    too_soon = client.post("/api/flights/1/commit")
    assert too_soon.status_code == 409
    assert too_soon.json()["detail"] == {"reason": "too_soon", "message": "try again in 30 s"}
    assert client.get("/api/flights/99").status_code == 404


def test_alarm_settings_default_save_and_reject_out_of_range(tmp_path):
    path = tmp_path / "tracker.db"
    client = TestClient(make_app(Database(path)))
    assert client.get("/api/settings/alarm").json() == {"stops_before": 1, "include_transfers": True}

    saved = client.put("/api/settings/alarm", json={"stops_before": 3, "include_transfers": False})
    assert (saved.status_code, saved.json()) == (200, {"stops_before": 3, "include_transfers": False})

    for stops in (0, 4):
        body = {"stops_before": stops, "include_transfers": True}
        assert client.put("/api/settings/alarm", json=body).status_code == 422
    reopened = TestClient(make_app(Database(path)))
    assert reopened.get("/api/settings/alarm").json() == {"stops_before": 3, "include_transfers": False}


def test_dismiss_answers_ok_or_409(tmp_path):
    app = make_app(Database(tmp_path / "tracker.db"))
    refused = []

    def dismiss():
        if refused:
            raise ValueError("nothing to dismiss in state on_train")

    app.state.manager.dismiss = dismiss
    client = TestClient(app)

    response = client.post("/api/journeys/current/dismiss")
    assert (response.status_code, response.json()) == (200, {"ok": True})
    refused.append(True)
    assert client.post("/api/journeys/current/dismiss").status_code == 409


def test_current_journey_socket_answers_like_the_get_route(tmp_path):
    app = make_app(Database(tmp_path / "tracker.db"))
    for snapshot in (None, {"state": "on_train", "journey_id": 7}):
        app.state.manager.snapshot = lambda: snapshot
        client = TestClient(app)
        with client.websocket_connect(
            "/api/journeys/current/socket", headers={"origin": "https://testserver"}
        ) as socket:
            assert socket.receive_json() == client.get("/api/journeys/current").json()


@pytest.mark.parametrize("origin", ["https://evil.example", "https://testserver.evil.example", "null", None])
def test_current_journey_socket_refuses_other_sites(tmp_path, origin):
    """Browsers let any site open a WebSocket, so where the rider is must not leak through it."""
    app = make_app(Database(tmp_path / "tracker.db"))
    app.state.manager.snapshot = lambda: {"state": "on_train"}
    with pytest.raises(WebSocketDisconnect):
        with TestClient(app).websocket_connect(
            "/api/journeys/current/socket", headers={"origin": origin} if origin else {}
        ):
            pass


def _two_city_app(tmp_path, monkeypatch):
    """시청 in Seoul and Busan, 서면 only in Busan; records each Tmap search as (start, end) latitudes."""
    app = make_app(Database(tmp_path / "tracker.db"))
    app.state.stations = StationRegistry([
        Station(station_id="0151", name="시청", line="1호선", lat=37.5657, lon=126.9769),
        Station(station_id="B1-28", name="시청", line="부산1호선", lat=35.1797, lon=129.0765),
        Station(station_id="B1-25", name="서면", line="부산1호선", lat=35.1577, lon=129.0591),
        Station(station_id="B1-40", name="노포", line="부산1호선", lat=35.2838, lon=129.0950),
    ])
    searches = []

    async def fake_search(app_key, start_lon, start_lat, end_lon, end_lat):
        searches.append((start_lat, end_lat))
        return TmapRouteSearchResult(itineraries=[make_itinerary("부산1호선")], raw_response_json="{}")

    monkeypatch.setattr("app.api.search_routes_with_raw_response", fake_search)
    return TestClient(app), searches


@pytest.mark.parametrize("body", [
    {"start": "시청", "end": "서면"},
    {"start": "서면", "end": "시청"},
    {"start": "서면", "end": "노포", "vias": [{"name": "시청"}]},
    {"start": "시청", "end": "서면", "start_id": "gone"},
])
def test_a_typed_name_in_both_cities_asks_the_rider_to_pick(tmp_path, monkeypatch, body):
    client, searches = _two_city_app(tmp_path, monkeypatch)

    response = client.post("/api/routes", json=body)

    assert response.status_code == 400
    assert response.json()["detail"] == "시청은(는) 여러 곳에 있어요. 목록에서 골라 주세요."
    assert searches == []


def test_a_picked_station_is_never_questioned(tmp_path, monkeypatch):
    client, searches = _two_city_app(tmp_path, monkeypatch)

    response = client.post("/api/routes", json={"start": "시청", "start_id": "B1-28", "end": "서면"})

    assert response.status_code == 200
    assert searches == [(35.1797, 35.1577)]


def test_current_journey_places_the_stops_a_boarded_train_still_has_to_pass(tmp_path):
    app = _line_4_app(tmp_path, "강남")
    app.state.manager = SimpleNamespace(
        track_between=lambda line_key, a, b: [a, b],
        snapshot=lambda: {
            "state": "on_train", "leg": {"start": "S7", "line_key": "4호선"},
            "approach": {"stops_away": 1, "status": "arrived", "before": ["S5", "강남"]},
        },
    )
    client = TestClient(app)

    body = client.get("/api/journeys/current").json()

    assert body["approach"] == {"stops_away": 1, "status": "arrived", "before": [
        {"name": "S5", "lat": None, "lon": None, "track": ["S5", "강남"]},
        {"name": "강남", "lat": 37.4980, "lon": 127.0277, "track": ["강남", "S7"]},
    ]}
    with client.websocket_connect("/api/journeys/current/socket", headers={"origin": "http://testserver"}) as socket:
        assert socket.receive_json() == body
