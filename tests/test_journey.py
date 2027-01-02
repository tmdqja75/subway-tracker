"""End-to-end state machine test with a scripted train feed and a fake Reitti."""

import asyncio
import sqlite3
from pathlib import Path

import pytest

from app import journey as journey_mod
from app.config import Settings
from app.db import Database
from app.journey import ActiveJourney, JourneyManager, alarm_due
from app.models import AlarmSettings, Itinerary, JourneyState, LegStation, OnboardTrain, SubwayLeg, TrackPoint, TrainStatus
from app.reitti import ReittiError
from app.subway_feed import LegTrainStatus, StationSnapshot, SubwayApiError, TrainEntry


def make_itinerary(shape: list | None = None) -> Itinerary:
    stations = [
        LegStation(index=0, name="양재", lat=37.4837, lon=127.0354),
        LegStation(index=1, name="매봉", lat=37.4870, lon=127.0468),
        LegStation(index=2, name="도곡", lat=37.4909, lon=127.0553),
    ]
    leg = SubwayLeg(
        route="수도권3호선", line_key="3호선", section_time=240,
        start_name="양재", end_name="도곡", stations=stations,
        shape=shape or [],
    )
    return Itinerary(
        total_time=240, transfer_count=0, total_walk_time=0, fare=1400,
        legs=[leg], summary=["🚇 수도권3호선: 양재 → 도곡"],
    )


class FakeNotificationSender:
    def __init__(self, gate: asyncio.Event | None = None):
        self.calls: list[tuple[int, int, str]] = []
        self.gate = gate

    async def send_claimed_deliveries(
        self, journey_id: int, leg_idx: int, destination_name: str,
    ) -> None:
        self.calls.append((journey_id, leg_idx, destination_name))
        if self.gate is not None:
            await self.gate.wait()


def test_history_estimated_column_migrates_existing_journeys(tmp_path: Path):
    db_path = tmp_path / "pre-history-estimated.db"
    conn = sqlite3.connect(db_path)
    conn.execute(
        "CREATE TABLE journeys (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, "
        "state TEXT NOT NULL, itinerary_json TEXT NOT NULL, current_leg_idx INTEGER NOT NULL DEFAULT 0, "
        "train_no TEXT, tracking_mode TEXT, leg_started_at INTEGER)"
    )
    conn.execute(
        "INSERT INTO journeys (created_at, state, itinerary_json) VALUES (1, 'awaiting_board', '{}')"
    )
    conn.commit()
    conn.close()

    db = Database(db_path)

    migrated = db.get_journey(1)
    assert migrated is not None
    assert migrated["history_estimated"] == 0
    assert migrated["ended_early"] == 0


def _settings(tmp_path: Path) -> Settings:
    return Settings(
        subway_api_url="http://subway.test", tmap_app_key="k",
        reitti_url="http://reitti.test", reitti_token="t",
        poll_interval_seconds=0, db_path=tmp_path / "t.db",
        _env_file=None,
    )


@pytest.fixture
def manager(tmp_path: Path, monkeypatch):
    manager = JourneyManager(Database(tmp_path / "t.db"), _settings(tmp_path))
    # Platform polling has its own tests (live_manager); keep the rest quiet.
    monkeypatch.setattr(manager, "_start_platform_watch", lambda: None)
    return manager


def _line3_snap(train_at: str | None = None, status: str = "") -> list[StationSnapshot]:
    """양재 → 매봉 → 도곡 line snapshot; train 3001 (dn bucket) at `train_at`."""
    return [
        StationSnapshot(
            name=name, up=[],
            dn=[TrainEntry(status=status, kind="일반", dest="도곡", no="3001")] if name == train_at else [],
        )
        for name in ("양재", "매봉", "도곡")
    ]


@pytest.fixture
async def live_manager(tmp_path: Path, monkeypatch):
    manager = JourneyManager(Database(tmp_path / "t.db"), _settings(tmp_path))
    manager.fetch_count = 0

    async def fake_fetch_line_snapshot(base_url, line_id):
        manager.fetch_count += 1
        return _line3_snap()

    monkeypatch.setattr(journey_mod, "fetch_line_snapshot", fake_fetch_line_snapshot)
    monkeypatch.setattr(journey_mod, "PLATFORM_POLL_SECONDS", 0.01)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    yield manager
    manager._stop_platform_watch()


def _uncovered_then_covered_itinerary() -> Itinerary:
    leg = make_itinerary().legs[0]
    return Itinerary(
        total_time=480, transfer_count=1, total_walk_time=0, fare=1400,
        legs=[leg.model_copy(update={"line_key": None}), leg], summary=["timer", "3호선"],
    )


def _watching(manager: JourneyManager) -> bool:
    return manager._platform_task is not None and not manager._platform_task.done()


async def test_platform_watch_records_snapshots_while_awaiting_board(live_manager):
    j = await live_manager.start_journey(make_itinerary())
    await asyncio.sleep(0.05)
    assert len(j.platform_snapshots) >= 2

    await live_manager.board("3001")

    assert live_manager._platform_task is None
    assert len(j.platform_snapshots) == 0
    fetched = live_manager.fetch_count
    await asyncio.sleep(0.05)
    assert live_manager.fetch_count == fetched


async def test_platform_watch_not_started_for_uncovered_leg(live_manager):
    itinerary = make_itinerary()
    uncovered = itinerary.model_copy(update={"legs": [itinerary.legs[0].model_copy(update={"line_key": None})]})

    await live_manager.start_journey(uncovered)

    assert live_manager._platform_task is None


async def test_platform_watch_stops_after_max_duration(live_manager, monkeypatch):
    monkeypatch.setattr(journey_mod, "PLATFORM_WATCH_MAX_SECONDS", 0.03)
    await live_manager.start_journey(make_itinerary())
    await asyncio.sleep(0.1)

    assert not _watching(live_manager)
    fetched = live_manager.fetch_count
    await asyncio.sleep(0.05)
    assert live_manager.fetch_count == fetched


async def test_platform_watch_continues_after_feed_error(live_manager, monkeypatch):
    calls = []

    async def flaky_fetch(base_url, line_id):
        calls.append(line_id)
        if len(calls) == 1:
            raise SubwayApiError("feed hiccup")
        return _line3_snap()

    monkeypatch.setattr(journey_mod, "fetch_line_snapshot", flaky_fetch)
    j = await live_manager.start_journey(make_itinerary())
    await asyncio.sleep(0.05)

    assert len(calls) >= 2
    assert len(j.platform_snapshots) >= 1


async def test_platform_watch_restarts_on_transfer_missed_and_resume(live_manager):
    j = await live_manager.start_journey(_uncovered_then_covered_itinerary())
    assert not _watching(live_manager)  # first leg has no realtime feed

    await live_manager.board(None)
    await live_manager.alight()
    assert j.leg_idx == 1 and _watching(live_manager)

    await live_manager.board("3001")
    assert not _watching(live_manager)
    await live_manager.missed_train()
    assert _watching(live_manager)

    resumed = JourneyManager(live_manager.db, live_manager.settings)
    resumed.resume_from_db()
    assert _watching(resumed)
    resumed._stop_platform_watch()

    await live_manager.cancel()
    assert not _watching(live_manager)


async def test_leg_snapshot_reuses_recent_snapshot(live_manager, monkeypatch):
    monkeypatch.setattr(live_manager, "_start_platform_watch", lambda: None)
    j = await live_manager.start_journey(make_itinerary())

    await live_manager.leg_snapshot(max_age=10)
    await live_manager.leg_snapshot(max_age=10)
    assert live_manager.fetch_count == 1

    await live_manager.leg_snapshot(max_age=0)
    assert live_manager.fetch_count == 2
    assert len(j.platform_snapshots) == 2


async def test_concurrent_leg_snapshot_calls_share_one_fetch(live_manager, monkeypatch):
    async def slow_fetch(base_url, line_id):
        live_manager.fetch_count += 1
        await asyncio.sleep(0.02)
        return _line3_snap()

    monkeypatch.setattr(journey_mod, "fetch_line_snapshot", slow_fetch)
    monkeypatch.setattr(live_manager, "_start_platform_watch", lambda: None)
    await live_manager.start_journey(make_itinerary())

    await asyncio.gather(live_manager.leg_snapshot(max_age=10), live_manager.leg_snapshot(max_age=10))

    assert live_manager.fetch_count == 1


async def test_leg_snapshot_drops_result_when_leg_changed_mid_fetch(live_manager, monkeypatch):
    async def slow_fetch(base_url, line_id):
        await asyncio.sleep(0.02)
        return _line3_snap()

    monkeypatch.setattr(journey_mod, "fetch_line_snapshot", slow_fetch)
    monkeypatch.setattr(live_manager, "_start_platform_watch", lambda: None)
    first = await live_manager.start_journey(make_itinerary())
    pending = asyncio.create_task(live_manager.leg_snapshot(max_age=0))
    await asyncio.sleep(0.005)

    await live_manager.cancel()
    second = await live_manager.start_journey(make_itinerary())
    await pending

    assert len(first.platform_snapshots) == 0
    assert len(second.platform_snapshots) == 0


async def test_picker_snapshot_still_buffers_after_watch_cap(live_manager, monkeypatch):
    monkeypatch.setattr(journey_mod, "PLATFORM_WATCH_MAX_SECONDS", 0.03)
    j = await live_manager.start_journey(make_itinerary())
    await asyncio.sleep(0.1)
    assert not _watching(live_manager)
    buffered = len(j.platform_snapshots)

    await live_manager.leg_snapshot(max_age=0)

    assert len(j.platform_snapshots) == buffered + 1


async def test_platform_polling_never_reaches_a_real_feed(manager, no_live_subway_feed):
    await manager.start_journey(make_itinerary())
    resumed = JourneyManager(manager.db, manager.settings)
    resumed.resume_from_db()
    await asyncio.sleep(0.01)
    resumed._stop_platform_watch()

    assert no_live_subway_feed
    assert set(no_live_subway_feed) == {"http://subway.test"}


async def test_starting_next_journey_keeps_completed_history_completed(manager):
    completed = await manager.start_journey(make_itinerary())
    completed.state = JourneyState.COMPLETED
    manager.db.update_journey(completed.id, state=JourneyState.COMPLETED)

    next_journey = await manager.start_journey(make_itinerary())

    assert manager.db.get_journey(completed.id)["state"] == JourneyState.COMPLETED
    assert next_journey.state == JourneyState.AWAITING_BOARD
    assert manager.db.get_journey(next_journey.id)["state"] == JourneyState.AWAITING_BOARD


@pytest.mark.parametrize(
    "state",
    [
        JourneyState.AWAITING_BOARD,
        JourneyState.ON_TRAIN,
        JourneyState.PUSHING,
        JourneyState.PUSH_FAILED,
    ],
)
async def test_starting_next_journey_cancels_existing_active_journey(manager, state):
    existing = await manager.start_journey(make_itinerary())
    existing.state = state
    manager.db.update_journey(existing.id, state=state)

    next_journey = await manager.start_journey(make_itinerary())

    assert manager.db.get_journey(existing.id)["state"] == JourneyState.CANCELLED
    assert next_journey.state == JourneyState.AWAITING_BOARD


async def test_full_leg_completes_and_pushes(manager, monkeypatch):
    # scripted feed: train 3001 walks the leg then arrives at the end station
    feed = [
        LegTrainStatus(leg_index=0, status="arrived", station_name="양재"),
        LegTrainStatus(leg_index=0, status="departed", station_name="양재"),
        LegTrainStatus(leg_index=1, status="arrived", station_name="매봉"),
        LegTrainStatus(leg_index=2, status="approaching", station_name="도곡"),
    ]
    calls = iter(feed)

    async def fake_locate_train(base_url, leg, train_no):
        return next(calls, feed[-1])

    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        return len(points)

    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)
    monkeypatch.setattr(journey_mod, "push_points", fake_push)

    j = await manager.start_journey(make_itinerary())
    assert j.state == JourneyState.AWAITING_BOARD

    await manager.board("3001")
    assert j.state == JourneyState.ON_TRAIN
    assert j.tracking_mode == "realtime"

    for _ in range(50):
        await asyncio.sleep(0.05)
        if j.state in (JourneyState.COMPLETED, JourneyState.PUSH_FAILED):
            break
    assert j.state == JourneyState.COMPLETED
    assert pushed, "points must be pushed to Reitti"
    assert pushed[-1].lat == pytest.approx(37.4909)  # ends at 도곡


async def test_uncovered_line_uses_timer_mode(manager, monkeypatch):
    async def fake_push(url, token, points, *, on_progress=None):
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)

    itinerary = make_itinerary()
    itinerary.legs[0].line_key = None  # not covered by realtime API

    j = await manager.start_journey(itinerary)
    await manager.board(None)
    assert j.tracking_mode == "timer"
    j.leg_started_at -= 3600  # pretend the ride already ran its course

    for _ in range(50):
        await asyncio.sleep(0.05)
        if j.state in (JourneyState.COMPLETED, JourneyState.PUSH_FAILED):
            break
    assert j.state == JourneyState.COMPLETED


async def test_local_realtime_interpolation_reports_the_next_station_for_between_status(manager):
    journey = await manager.start_journey(make_itinerary())
    journey.anchor_idx = 0
    journey.anchor_phase = "segment"
    journey.anchor_time = 0
    journey.last_status = TrainStatus(
        train_no="3001",
        station_name="양재",
        station_index=0,
        status="departed",
        lat=journey.leg.stations[0].lat,
        lon=journey.leg.stations[0].lon,
        updated_at=0,
    )

    manager._local_realtime_update(journey, now=30)

    assert journey.last_status is not None
    assert journey.last_status.status == "between"
    assert journey.last_status.station_index == 1


async def test_failed_push_exposes_details_and_retry_resends_all_points(manager, monkeypatch):
    attempts = []

    async def fake_push(url, token, points, *, on_progress=None):
        attempts.append(points)
        if len(attempts) == 1:
            raise ReittiError(
                "Reitti auth failed (401)",
                reason="authentication",
                sent_points=0,
            )
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    j = await manager.start_journey(make_itinerary())
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4837, lon=127.0354, ts=1, estimated=False))
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4909, lon=127.0553, ts=2, estimated=False))

    await manager._push_to_reitti(j)

    assert j.state == JourneyState.PUSH_FAILED
    assert manager.snapshot()["transfer"] == {
        "reason": "authentication",
        "message": "Reitti 인증이 거부됐어요. 서버 토큰을 확인하세요.",
        "detail": "Reitti auth failed (401)",
        "sent_points": 0,
        "total_points": 2,
        "remaining_points": 2,
        "progress_percent": 0,
        "can_retry": True,
    }

    await manager.retry_push()
    for _ in range(10):
        await asyncio.sleep(0)
        if j.state == JourneyState.COMPLETED:
            break

    assert j.state == JourneyState.COMPLETED
    assert len(attempts) == 2
    assert attempts[1] == attempts[0]
    assert manager.snapshot()["transfer"] == {
        "sent_points": 2,
        "total_points": 2,
        "remaining_points": 0,
        "progress_percent": 100,
    }


async def test_commit_to_timeline_sends_the_journey_time_range(manager, monkeypatch):
    calls = []

    async def fake_commit(url, token, device_id, t_start_ms, t_end_ms):
        calls.append((url, token, device_id, t_start_ms, t_end_ms))

    monkeypatch.setattr(journey_mod, "commit_workbench_patch", fake_commit)
    j = await manager.start_journey(make_itinerary())
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4837, lon=127.0354, ts=1, estimated=False))
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4909, lon=127.0553, ts=2, estimated=False))
    j.state = JourneyState.COMPLETED
    manager.db.update_journey(j.id, state=JourneyState.COMPLETED)

    await manager.commit_to_timeline()

    assert calls == [("http://reitti.test", "t", manager.settings.reitti_device_id, 1000, 3000)]


async def test_commit_to_timeline_requires_a_completed_journey(manager, monkeypatch):
    called = False

    async def fake_commit(*args):
        nonlocal called
        called = True

    monkeypatch.setattr(journey_mod, "commit_workbench_patch", fake_commit)
    j = await manager.start_journey(make_itinerary())

    with pytest.raises(ValueError):
        await manager.commit_to_timeline()

    assert called is False


async def test_commit_to_timeline_propagates_reitti_errors(manager, monkeypatch):
    async def fake_commit(url, token, device_id, t_start_ms, t_end_ms):
        raise ReittiError("boom", reason="rejected")

    monkeypatch.setattr(journey_mod, "commit_workbench_patch", fake_commit)
    j = await manager.start_journey(make_itinerary())
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4837, lon=127.0354, ts=1, estimated=False))
    j.state = JourneyState.COMPLETED
    manager.db.update_journey(j.id, state=JourneyState.COMPLETED)

    with pytest.raises(ReittiError):
        await manager.commit_to_timeline()


async def test_debug_retry_push_resends_cancelled_journey_points(manager, monkeypatch):
    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    journey = await manager.start_journey(make_itinerary())
    manager.db.add_point(journey.id, 0, TrackPoint(lat=37.4837, lon=127.0354, ts=1, estimated=False))
    await manager.cancel()

    await manager.retry_debug_push(journey.id)
    assert manager._push_task is not None
    await manager._push_task

    assert pushed == [TrackPoint(lat=37.4837, lon=127.0354, ts=1, estimated=False)]
    assert manager.db.get_journey(journey.id)["state"] == JourneyState.COMPLETED


async def test_debug_retry_push_resends_failed_journey_points_without_active_tracker(manager, monkeypatch):
    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    journey_id = manager.db.create_journey(make_itinerary(), JourneyState.PUSH_FAILED)
    manager.db.add_point(
        journey_id,
        0,
        TrackPoint(lat=37.4909, lon=127.0553, ts=2, estimated=False),
    )

    await manager.retry_debug_push(journey_id)
    assert manager._push_task is not None
    await manager._push_task

    assert pushed == [TrackPoint(lat=37.4909, lon=127.0553, ts=2, estimated=False)]
    assert manager.db.get_journey(journey_id)["state"] == JourneyState.COMPLETED


async def test_debug_retry_push_completes_a_cancelled_journey_without_points(manager, monkeypatch):
    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    journey_id = manager.db.create_journey(make_itinerary(), JourneyState.CANCELLED)

    await manager.retry_debug_push(journey_id)
    assert manager._push_task is not None
    await manager._push_task

    assert pushed == []
    assert manager.db.get_journey(journey_id)["state"] == JourneyState.COMPLETED


async def test_alight_far_ahead_of_tracked_train_rebuilds_leg_on_schedule(manager, monkeypatch):
    async def fake_push(url, token, points, *, on_progress=None):
        return len(points)

    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            return FakeTime._t

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    monkeypatch.setattr(journey_mod, "time", FakeTime)

    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    manager._stop_tracker()
    # the tracked (wrong) train is still at the origin when the rider alights
    # 30 minutes later; its last live point sits 5s before the alight press
    FakeTime._t += 1800
    manager._emit_at(j, 37.4837, 127.0354, int(FakeTime._t) - 5, estimated=False)
    j.last_arrival_time = FakeTime._t - 5

    await manager.alight()
    await manager._push_task

    points = manager.db.get_points(j.id)
    assert (points[0].ts, points[0].lat, points[0].estimated) == (1_000_000, 37.4837, False)
    assert (points[-1].ts, points[-1].lat, points[-1].estimated) == (1_001_800, 37.4909, False)
    # the middle station is passed halfway through, not squeezed into the last seconds
    middle = [p.ts for p in points if p.lat == 37.4870]
    assert middle and all(1_000_800 < ts < 1_001_000 for ts in middle)
    # the stale live point from the trailing train is gone
    assert not any(p.ts == 1_001_795 for p in points)


async def test_final_alight_starts_background_push_and_exposes_live_progress(manager, monkeypatch):
    first_point_sent = asyncio.Event()
    finish_push = asyncio.Event()

    async def fake_push(url, token, points, *, on_progress=None):
        assert on_progress is not None
        await on_progress(1)
        first_point_sent.set()
        await finish_push.wait()
        await on_progress(2)
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    j = await manager.start_journey(make_itinerary())
    await manager.board(None)
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4837, lon=127.0354, ts=1, estimated=False))
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4909, lon=127.0553, ts=2, estimated=False))
    await manager.alight()
    await first_point_sent.wait()

    assert j.state == JourneyState.PUSHING
    assert manager.snapshot()["transfer"] == {
        "sent_points": 1,
        "total_points": 4,
        "remaining_points": 3,
        "progress_percent": 25,
    }

    finish_push.set()
    await manager._push_task

    assert j.state == JourneyState.COMPLETED
    assert manager.snapshot()["transfer"] == {
        "sent_points": 4,
        "total_points": 4,
        "remaining_points": 0,
        "progress_percent": 100,
    }


def test_failed_push_is_resumed_after_restart(manager):
    j = asyncio.run(manager.start_journey(make_itinerary()))
    manager.db.update_journey(
        j.id,
        state=JourneyState.PUSH_FAILED,
        error="Reitti unreachable after 1 points: connection reset",
        error_reason="connection",
        error_sent_points=1,
        error_total_points=3,
    )
    resumed = JourneyManager(manager.db, manager.settings)

    resumed.resume_from_db()

    assert resumed.active is not None
    assert resumed.active.state == JourneyState.PUSH_FAILED
    assert resumed.snapshot()["transfer"] == {
        "reason": "connection",
        "message": "Reitti 서버에 연결하지 못했어요. 네트워크와 서버 상태를 확인하세요.",
        "detail": "Reitti unreachable after 1 points: connection reset",
        "sent_points": 1,
        "total_points": 3,
        "remaining_points": 2,
        "progress_percent": 33,
        "can_retry": True,
    }


async def test_in_progress_push_resumes_from_last_confirmed_point_after_restart(manager, monkeypatch):
    j = await manager.start_journey(make_itinerary())
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4837, lon=127.0354, ts=1, estimated=False))
    manager.db.add_point(j.id, 0, TrackPoint(lat=37.4909, lon=127.0553, ts=2, estimated=False))
    manager.db.update_journey(
        j.id,
        state=JourneyState.PUSHING,
        transfer_sent_points=1,
        transfer_total_points=2,
    )
    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        assert on_progress is not None
        await on_progress(1)
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    resumed = JourneyManager(manager.db, manager.settings)
    resumed.resume_from_db()

    assert resumed.active is not None
    assert resumed.active.state == JourneyState.PUSHING
    assert resumed._push_task is not None
    await resumed._push_task

    assert [point.ts for point in pushed] == [2]
    snapshot = resumed.snapshot()
    assert snapshot is not None
    assert snapshot["transfer"] == {
        "sent_points": 2,
        "total_points": 2,
        "remaining_points": 0,
        "progress_percent": 100,
    }


async def test_arrivals_log_linestring_path(manager, monkeypatch):
    # track geometry with curve vertices between the three stations
    shape = [
        [37.4837, 127.0354],           # 양재
        [37.4850, 127.0400],           # curve vertex
        [37.4862, 127.0440],           # curve vertex
        [37.4870, 127.0468],           # 매봉
        [37.4885, 127.0500],           # curve vertex
        [37.4909, 127.0553],           # 도곡
    ]
    feed = [
        LegTrainStatus(leg_index=0, status="departed", station_name="양재"),
        LegTrainStatus(leg_index=1, status="arrived", station_name="매봉"),  # arrival -> log segment
        LegTrainStatus(leg_index=2, status="arrived", station_name="도곡"),
    ]
    calls = iter(feed)

    async def fake_locate_train(base_url, leg, train_no):
        return next(calls, feed[-1])

    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        return len(points)

    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)
    monkeypatch.setattr(journey_mod, "push_points", fake_push)

    # advance the clock 5s per lookup so points don't collide on epoch seconds
    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            FakeTime._t += 5
            return FakeTime._t

    monkeypatch.setattr(journey_mod, "time", FakeTime)

    j = await manager.start_journey(make_itinerary(shape=shape))
    await manager.board("3001")
    for _ in range(50):
        await asyncio.sleep(0.05)
        if j.state in (JourneyState.COMPLETED, JourneyState.PUSH_FAILED):
            break
    assert j.state == JourneyState.COMPLETED
    logged = {(round(p.lat, 4), round(p.lon, 4)) for p in pushed}
    # curve vertices from the linestring must appear in the logged path
    assert (37.4850, 127.0400) in logged or (37.4862, 127.0440) in logged
    assert (37.4885, 127.0500) in logged


async def test_waiting_for_train_does_not_reset_linestring_log_clock(manager, monkeypatch):
    shape = [
        [37.4837, 127.0354],
        [37.4850, 127.0400],
        [37.4862, 127.0440],
        [37.4870, 127.0468],
        [37.4885, 127.0500],
        [37.4909, 127.0553],
    ]

    async def fake_locate_train(base_url, leg, train_no):
        return LegTrainStatus(leg_index=None, status="arrived", station_name="개포동")

    class FakeTime:
        @staticmethod
        def time():
            return 1_000_040.0

    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)
    monkeypatch.setattr(journey_mod, "time", FakeTime)

    j = await manager.start_journey(make_itinerary(shape=shape))
    j.state = JourneyState.ON_TRAIN
    j.train_no = "3001"
    j.tracking_mode = "realtime"
    j.leg_started_at = 1_000_000
    j.prepare_leg()
    j.last_arrival_time = 1_000_000.0
    manager._emit_at(j, shape[0][0], shape[0][1], 1_000_000, estimated=False)

    await manager._realtime_update(j)
    await manager._complete_leg(j)

    logged = {
        (round(point.lat, 4), round(point.lon, 4))
        for point in manager.db.get_points(j.id)
    }
    assert (37.4850, 127.0400) in logged
    assert (37.4885, 127.0500) in logged


async def test_transfer_walk_linestring_logged_before_next_subway_leg(manager, monkeypatch):
    first = SubwayLeg(
        route="수도권2호선", line_key=None, section_time=120,
        start_name="강남", end_name="사당",
        stations=[
            LegStation(index=0, name="강남", lat=37.4980, lon=127.0277),
            LegStation(index=1, name="사당", lat=37.4766, lon=126.9816),
        ],
        shape=[[37.4980, 127.0277], [37.4766, 126.9816]],
        transfer_walk_time=120,
        transfer_walk_shape=[
            [37.4766, 126.9816],
            [37.4767, 126.9813],
            [37.4768, 126.9817],
        ],
    )
    second = SubwayLeg(
        route="수도권4호선", line_key=None, section_time=120,
        start_name="사당", end_name="서울역",
        stations=[
            LegStation(index=0, name="사당", lat=37.4768, lon=126.9817),
            LegStation(index=1, name="서울역", lat=37.5535, lon=126.9728),
        ],
        shape=[[37.4768, 126.9817], [37.5535, 126.9728]],
    )
    itinerary = Itinerary(
        total_time=360, transfer_count=1, total_walk_time=120, fare=1600,
        legs=[first, second],
        summary=[
            "🚇 수도권2호선: 강남 → 사당",
            "🚶 도보 2분",
            "🚇 수도권4호선: 사당 → 서울역",
        ],
    )
    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)

    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            FakeTime._t += 10
            return FakeTime._t

    monkeypatch.setattr(journey_mod, "time", FakeTime)

    j = await manager.start_journey(itinerary)
    await manager.board(None)
    await manager.alight()
    assert j.state == JourneyState.AWAITING_BOARD

    await manager.board(None)
    await manager.alight()

    for _ in range(10):
        await asyncio.sleep(0)
        if j.state == JourneyState.COMPLETED:
            break
    assert j.state == JourneyState.COMPLETED
    logged = {(round(p.lat, 4), round(p.lon, 4)) for p in pushed}
    assert (37.4767, 126.9813) in logged


async def test_a_retried_boarding_records_the_transfer_walk_once(manager, monkeypatch):
    first = SubwayLeg(
        route="수도권2호선", line_key=None, section_time=120,
        start_name="강남", end_name="사당",
        stations=[
            LegStation(index=0, name="강남", lat=37.4980, lon=127.0277),
            LegStation(index=1, name="사당", lat=37.4766, lon=126.9816),
        ],
        shape=[[37.4980, 127.0277], [37.4766, 126.9816]],
        transfer_walk_time=120,
        transfer_walk_shape=[
            [37.4766, 126.9816],
            [37.4767, 126.9813],
            [37.4768, 126.9817],
        ],
    )
    second = SubwayLeg(
        route="수도권4호선", line_key=None, section_time=120,
        start_name="사당", end_name="서울역",
        stations=[
            LegStation(index=0, name="사당", lat=37.4768, lon=126.9817),
            LegStation(index=1, name="서울역", lat=37.5535, lon=126.9728),
        ],
        shape=[[37.4768, 126.9817], [37.5535, 126.9728]],
    )
    itinerary = Itinerary(
        total_time=360, transfer_count=1, total_walk_time=120, fare=1600,
        legs=[first, second],
        summary=["🚇 수도권2호선: 강남 → 사당", "🚶 도보 2분", "🚇 수도권4호선: 사당 → 서울역"],
    )
    j = await manager.start_journey(itinerary)
    manager._emit_at(j, first.stations[-1].lat, first.stations[-1].lon, 1_000_000, estimated=False)

    # a crash between the point writes and the state commit runs board() again
    j.leg_idx = 1
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    clock = _clock(monkeypatch, 1_000_100.0)
    await manager.board(None)
    j.state = JourneyState.AWAITING_BOARD
    clock.now = 1_000_200.0
    await manager.board(None)

    points = manager.db.get_points(j.id)
    assert [[p.lat, p.lon] for p in points] == first.transfer_walk_shape


async def test_missed_train_returns_to_picker(manager, monkeypatch):
    async def fake_locate_train(base_url, leg, train_no):
        return None

    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)

    j = await manager.start_journey(make_itinerary())
    await manager.board("9999")
    await manager.missed_train()
    assert j.state == JourneyState.AWAITING_BOARD
    assert j.train_no is None


def test_realtime_polling_slows_while_cruising_and_speeds_near_stations(manager, monkeypatch):
    manager.settings.poll_interval_seconds = 5

    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            return FakeTime._t

    monkeypatch.setattr(journey_mod, "time", FakeTime)

    j = ActiveJourney(1, make_itinerary())
    j.state = JourneyState.ON_TRAIN
    j.train_no = "3001"
    j.tracking_mode = "realtime"
    j.prepare_leg()
    j.anchor_idx = 0
    j.anchor_phase = "segment"
    j.anchor_time = 1_000_000.0

    FakeTime._t = 1_000_030.0
    assert manager._next_poll_delay(j) == 30

    FakeTime._t = 1_000_070.0
    assert manager._next_poll_delay(j) == 5


def test_short_segments_do_not_spend_entire_segment_in_fast_poll_window(manager, monkeypatch):
    manager.settings.poll_interval_seconds = 5

    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            return FakeTime._t

    monkeypatch.setattr(journey_mod, "time", FakeTime)

    itinerary = make_itinerary()
    itinerary.legs[0].section_time = 80  # 40s per station hop
    j = ActiveJourney(1, itinerary)
    j.state = JourneyState.ON_TRAIN
    j.train_no = "3001"
    j.tracking_mode = "realtime"
    j.prepare_leg()
    j.anchor_idx = 0
    j.anchor_phase = "segment"
    j.anchor_time = 1_000_000.0

    FakeTime._t = 1_000_010.0
    assert manager._next_poll_delay(j) == 14

    FakeTime._t = 1_000_025.0
    assert manager._next_poll_delay(j) == 5


async def test_realtime_tick_skips_subway_feed_fetch_until_next_poll_deadline(manager, monkeypatch):
    manager.settings.poll_interval_seconds = 5
    calls = []

    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            return FakeTime._t

    async def fake_locate_train(base_url, leg, train_no):
        calls.append(FakeTime._t)
        return LegTrainStatus(leg_index=0, status="departed", station_name="양재")

    monkeypatch.setattr(journey_mod, "time", FakeTime)
    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)

    j = ActiveJourney(1, make_itinerary())
    j.state = JourneyState.ON_TRAIN
    j.train_no = "3001"
    j.tracking_mode = "realtime"
    j.prepare_leg()

    await manager._tick(j)
    assert calls == [1_000_000.0]

    FakeTime._t = 1_000_005.0
    await manager._tick(j)
    assert calls == [1_000_000.0]

    FakeTime._t = 1_000_030.0
    await manager._tick(j)
    assert calls == [1_000_000.0, 1_000_030.0]


async def test_missing_train_fallback_is_based_on_elapsed_time(manager, monkeypatch):
    manager.settings.poll_interval_seconds = 5

    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            return FakeTime._t

    async def fake_locate_train(base_url, leg, train_no):
        return None

    monkeypatch.setattr(journey_mod, "time", FakeTime)
    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)

    j = ActiveJourney(1, make_itinerary())
    j.state = JourneyState.ON_TRAIN
    j.train_no = "9999"
    j.tracking_mode = "realtime"
    j.prepare_leg()

    for elapsed in (0, 5, 10, 15):
        FakeTime._t = 1_000_000.0 + elapsed
        await manager._tick(j)
        assert j.tracking_mode == "realtime"

    FakeTime._t = 1_000_091.0
    await manager._tick(j)
    assert j.tracking_mode == "timer"


async def test_onboard_departure_backfills_estimated_history_and_station_dwell(manager, monkeypatch):
    shape = [
        [37.4837, 127.0354],
        [37.4850, 127.0400],
        [37.4870, 127.0468],
        [37.4885, 127.0500],
        [37.4909, 127.0553],
    ]
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary(shape=shape))

    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="3001", line_name="3호선", terminus="도곡",
            direction_label="도곡 방면", station_name="매봉", station_index=1,
            status="departed", observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )

    points = manager.db.get_points(journey.id)
    assert [point.ts for point in points] == sorted(point.ts for point in points)
    assert all(point.estimated for point in points[:-1])
    assert points[-1] == TrackPoint(lat=37.4870, lon=127.0468, ts=1_000_000, estimated=False)
    # The 120-second station budget gives a 30-second dwell at 매봉: its
    # estimated arrival and the later live departure share the station coords.
    assert TrackPoint(lat=37.4870, lon=127.0468, ts=999_970, estimated=True) in points
    assert any(
        point.lat == pytest.approx(37.4850) and point.lon == pytest.approx(127.0400) and point.estimated
        for point in points
    )
    assert journey.logged_idx == 1
    assert journey.last_arrival_time == 1_000_000
    assert journey.anchor_idx == 1
    assert journey.anchor_phase == "segment"
    assert manager.snapshot()["history_estimated"] is True


@pytest.mark.parametrize(
    ("status", "station_index", "station_name", "expected_phase", "expected_anchor_idx"),
    [
        ("arrived", 1, "매봉", "station", 1),
        ("between", 2, "도곡", "segment", 1),
    ],
)
async def test_onboard_station_and_between_anchors_continue_from_live_position(
    manager, monkeypatch, status, station_index, station_name, expected_phase, expected_anchor_idx,
):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())

    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="3001", line_name="3호선", terminus="도곡",
            direction_label="도곡 방면", station_name=station_name, station_index=station_index,
            status=status, observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )

    live = manager.db.get_points(journey.id)[-1]
    assert live.ts == 1_000_000
    assert live.estimated is False
    assert journey.anchor_idx == expected_anchor_idx
    assert journey.anchor_phase == expected_phase
    assert journey.state == JourneyState.ON_TRAIN
    assert journey.last_status is not None
    assert journey.last_status.status == status
    if status == "between":
        assert journey.logged_idx == 1
        assert (live.lat, live.lon) != (journey.leg.stations[1].lat, journey.leg.stations[1].lon)
        assert (live.lat, live.lon) != (journey.leg.stations[2].lat, journey.leg.stations[2].lon)
    else:
        assert journey.logged_idx == 1


async def test_history_estimated_persists_and_ordinary_board_remains_false(manager, monkeypatch):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    ordinary = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    assert manager.db.get_journey(ordinary.id)["history_estimated"] == 0
    assert manager.snapshot()["history_estimated"] is False

    estimated = await manager.start_journey(make_itinerary())
    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="3002", line_name="3호선", terminus="도곡",
            direction_label="도곡 방면", station_name="매봉", station_index=1,
            status="arrived", observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )
    resumed = JourneyManager(manager.db, manager.settings)
    monkeypatch.setattr(resumed, "_start_tracker", lambda: None)
    resumed.resume_from_db()

    assert manager.db.get_journey(estimated.id)["history_estimated"] == 1
    assert resumed.active is not None
    assert resumed.snapshot()["history_estimated"] is True


async def test_onboard_origin_departure_starts_from_live_anchor_without_backfilled_segment(
    manager, monkeypatch,
):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())

    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="3001", line_name="3호선", terminus="도곡",
            direction_label="도곡 방면", station_name="양재", station_index=0,
            status="departed", observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )

    points = manager.db.get_points(journey.id)
    assert points == [
        TrackPoint(lat=37.4837, lon=127.0354, ts=999_970, estimated=True),
        TrackPoint(lat=37.4837, lon=127.0354, ts=1_000_000, estimated=False),
    ]
    assert journey.state == JourneyState.ON_TRAIN
    assert journey.history_estimated is True
    assert manager.snapshot()["history_estimated"] is True
    assert journey.logged_idx == 0
    assert journey.anchor_idx == 0
    assert journey.anchor_phase == "segment"
    assert journey.last_status is not None
    assert journey.last_status.status == "departed"


async def test_resumed_onboard_history_keeps_live_anchor_and_does_not_replay_backfill(
    manager, monkeypatch,
):
    shape = [
        [37.4837, 127.0354],
        [37.4850, 127.0400],
        [37.4870, 127.0468],
        [37.4885, 127.0500],
        [37.4909, 127.0553],
    ]

    class FakeTime:
        _t = 1_000_000.0

        @staticmethod
        def time():
            return FakeTime._t

    async def fake_locate_train(base_url, leg, train_no):
        return LegTrainStatus(leg_index=1, status="departed", station_name="매봉")

    monkeypatch.setattr(journey_mod, "time", FakeTime)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary(shape=shape))
    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="3001", line_name="3호선", terminus="도곡",
            direction_label="도곡 방면", station_name="매봉", station_index=1,
            status="departed", observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )
    reconstructed = manager.db.get_points(journey.id)

    resumed = JourneyManager(manager.db, manager.settings)
    monkeypatch.setattr(resumed, "_start_tracker", lambda: None)
    monkeypatch.setattr(resumed, "_start_push", lambda *args, **kwargs: None)
    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)
    resumed.resume_from_db()
    assert resumed.active is not None

    FakeTime._t = 1_000_005.0
    await resumed._realtime_update(resumed.active)

    # The same live departure may be the first update after restart, but it
    # must not replay the estimated origin-to-매봉 geometry or overwrite anchor.
    assert manager.db.get_points(journey.id) == reconstructed
    assert resumed.active.logged_idx == 1
    assert resumed.active.anchor_idx == 1
    assert resumed.active.anchor_phase == "segment"

    async def at_end(base_url, leg, train_no):
        return LegTrainStatus(leg_index=2, status="arrived", station_name="도곡")

    monkeypatch.setattr(journey_mod, "locate_train", at_end)
    FakeTime._t = 1_000_120.0
    await resumed._realtime_update(resumed.active)

    continued = manager.db.get_points(journey.id)
    assert [point.ts for point in continued] == sorted(point.ts for point in continued)
    assert (37.4850, 127.0400) not in {
        (round(point.lat, 4), round(point.lon, 4)) for point in continued[len(reconstructed):]
    }
    assert (37.4885, 127.0500) in {
        (round(point.lat, 4), round(point.lon, 4)) for point in continued
    }
    assert continued[-1] == TrackPoint(lat=37.4909, lon=127.0553, ts=1_000_120, estimated=False)


def _transfer_itinerary() -> Itinerary:
    """Timer-mode 2호선 leg, a walk, then a covered 4호선 사당 → 충무로 → 서울역 leg."""
    first = SubwayLeg(
        route="수도권2호선", line_key=None, section_time=120,
        start_name="강남", end_name="사당",
        stations=[
            LegStation(index=0, name="강남", lat=37.4980, lon=127.0277),
            LegStation(index=1, name="사당", lat=37.4766, lon=126.9816),
        ],
        shape=[[37.4980, 127.0277], [37.4766, 126.9816]],
        transfer_walk_time=120,
        transfer_walk_shape=[
            [37.4766, 126.9816],
            [37.4767, 126.9813],
            [37.4768, 126.9817],
        ],
    )
    second = SubwayLeg(
        route="수도권4호선", line_key="4호선", section_time=240,
        start_name="사당", end_name="서울역",
        stations=[
            LegStation(index=0, name="사당", lat=37.4768, lon=126.9817),
            LegStation(index=1, name="충무로", lat=37.5614, lon=126.9940),
            LegStation(index=2, name="서울역", lat=37.5547, lon=126.9706),
        ],
        shape=[
            [37.4768, 126.9817], [37.5200, 126.9880], [37.5614, 126.9940],
            [37.5580, 126.9820], [37.5547, 126.9706],
        ],
    )
    return Itinerary(
        total_time=480, transfer_count=1, total_walk_time=120, fare=1600,
        legs=[first, second], summary=["2호선", "도보", "4호선"],
    )


async def test_onboard_later_leg_retains_transfer_walk_before_reconstructed_history(manager, monkeypatch):
    itinerary = _transfer_itinerary()

    class FakeTime:
        @staticmethod
        def time():
            return 999_700.0

    monkeypatch.setattr(journey_mod, "time", FakeTime)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(itinerary)
    await manager.board(None)
    await manager.alight()
    assert journey.leg_idx == 1
    assert journey.state == JourneyState.AWAITING_BOARD
    # The real transfer clock can be later than the schedule-derived origin of
    # an already-progressed train.  It must not put walk geometry after that
    # reconstructed ride history.
    journey.transfer_started_at = 999_900.0

    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="4001", line_name="4호선", terminus="서울역",
            direction_label="서울역 방면", station_name="충무로", station_index=1,
            status="departed", observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )

    points = manager.db.get_points(journey.id)
    transfer_midpoint = next(
        point for point in points
        if point.lat == pytest.approx(37.4767) and point.lon == pytest.approx(126.9813)
    )
    assert transfer_midpoint.estimated is True
    assert 999_700 < transfer_midpoint.ts < 999_850
    assert [point.ts for point in points] == sorted(point.ts for point in points)
    # The walk ends no later than the reconstructed origin at 999850, then the
    # later-leg history reaches the live non-estimated onboard anchor at 1m.
    assert points[-1] == TrackPoint(
        lat=37.5614, lon=126.9940, ts=1_000_000, estimated=False,
    )


def _line2_itinerary() -> Itinerary:
    names = ["성수", "건대입구", "구의", "강변"]
    stations = [LegStation(index=i, name=n, lat=37.54 + i * 0.001, lon=127.05 + i * 0.01) for i, n in enumerate(names)]
    leg = SubwayLeg(
        route="수도권2호선", line_key="2호선", section_time=360,
        start_name="성수", end_name="강변", stations=stations, shape=[],
    )
    return Itinerary(
        total_time=360, transfer_count=0, total_walk_time=0, fare=1400,
        legs=[leg], summary=["🚇 수도권2호선: 성수 → 강변"],
    )


@pytest.mark.parametrize(
    ("itinerary", "line", "terminus", "station_index", "station_name"),
    [
        # Line 3: the train runs past the rider's stop to its own terminus.
        (make_itinerary, "3호선", "오금", 0, "양재"),
        # Line 2 loop: 성수-bound trains pass 성수 and come back a lap later.
        (_line2_itinerary, "2호선", "성수", 1, "건대입구"),
        (_line2_itinerary, "2호선", "외선순환", 0, "성수"),
    ],
)
async def test_onboard_tracking_accepts_train_whose_terminus_is_beyond_or_behind_the_leg(
    manager, monkeypatch, itinerary, line, terminus, station_index, station_name,
):
    """Direction comes from the feed's up/dn list, not from the train's terminus."""
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(itinerary())

    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="2001", line_name=line, terminus=terminus,
            direction_label=f"{terminus}행", station_name=station_name, station_index=station_index,
            status="departed", observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )

    assert journey.state == JourneyState.ON_TRAIN


@pytest.mark.parametrize(
    ("status", "station_index", "station_name"),
    [
        ("arrived", 0, "양재"),
        ("approaching", 0, "양재"),
        ("departed", 2, "도곡"),
        ("arrived", 2, "도곡"),
        ("approaching", 2, "도곡"),
    ],
)
async def test_onboard_tracking_rejects_origin_arrival_and_at_end_candidates_without_transition(
    manager, monkeypatch, status, station_index, station_name,
):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())

    with pytest.raises(ValueError, match="outside the active leg"):
        await manager.begin_realtime_tracking_from_onboard(
            OnboardTrain(
                train_no="3001", line_name="3호선", terminus="도곡",
                direction_label="도곡 방면", station_name=station_name, station_index=station_index,
                status=status, observed_at=1_000_000, matches_direction=True,
                is_express=False,
            )
        )

    assert journey.state == JourneyState.AWAITING_BOARD
    assert manager.db.get_journey(journey.id)["history_estimated"] == 0


async def test_stop_and_send_pushes_points_tracked_so_far_mid_leg(manager, monkeypatch):
    feed = [
        LegTrainStatus(leg_index=0, status="arrived", station_name="양재"),
        LegTrainStatus(leg_index=0, status="departed", station_name="양재"),
    ]
    calls = iter(feed)

    async def fake_locate_train(base_url, leg, train_no):
        return next(calls, feed[-1])

    pushed = []

    async def fake_push(url, token, points, *, on_progress=None):
        pushed.extend(points)
        return len(points)

    monkeypatch.setattr(journey_mod, "locate_train", fake_locate_train)
    monkeypatch.setattr(journey_mod, "push_points", fake_push)

    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    for _ in range(10):
        await asyncio.sleep(0.05)
        if j.anchor_phase == "segment":
            break
    assert j.anchor_phase == "segment"  # departed 양재, running toward 매봉

    await manager.stop_and_send()

    assert j.state == JourneyState.PUSHING
    await manager._push_task

    assert j.state == JourneyState.COMPLETED
    assert pushed, "points tracked before stopping must be pushed to Reitti"
    assert pushed[-1].lat != pytest.approx(37.4909)  # never reached 도곡
    assert pushed[-1].estimated is True


async def test_stop_and_send_uses_timer_progress_for_uncovered_lines(manager, monkeypatch):
    async def fake_push(url, token, points, *, on_progress=None):
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)

    itinerary = make_itinerary()
    itinerary.legs[0].line_key = None  # timer mode
    j = await manager.start_journey(itinerary)
    await manager.board(None)
    j.leg_started_at -= 120  # halfway through the 240s leg

    await manager.stop_and_send()

    assert j.state == JourneyState.PUSHING
    await manager._push_task
    assert j.state == JourneyState.COMPLETED


async def test_stop_and_send_requires_an_active_ride(manager):
    await manager.start_journey(make_itinerary())

    with pytest.raises(ValueError):
        await manager.stop_and_send()


def _alarm_leg(count: int) -> SubwayLeg:
    names = [f"역{i}" for i in range(count)]
    return SubwayLeg(
        route="수도권3호선", line_key="3호선", section_time=60 * count, start_name=names[0], end_name=names[-1],
        stations=[LegStation(index=i, name=name, lat=37.5, lon=127.0) for i, name in enumerate(names)],
    )


def _alarm_status(kind: str, index: int | None) -> TrainStatus:
    return TrainStatus(
        train_no="3001", station_name="ignored", station_index=index, status=kind, lat=0, lon=0, updated_at=1,
    )


@pytest.mark.parametrize(("kind", "index", "stops", "due"), [
    ("departed", 4, 1, True), ("between", 5, 1, True), ("estimated", 4, 1, True),
    ("arrived", 4, 1, False), ("departed", 3, 1, False), ("between", 4, 1, False),
    ("departed", 2, 3, True), ("arrived", 2, 3, False), ("departed", 1, 3, False),
    ("arrived", 3, 3, True), ("approaching", 3, 3, True),  # the feed skipped the departure
    ("approaching", 5, 1, False), ("arrived", 5, 3, False),  # already there
    ("before_leg", None, 3, False), ("departed", None, 1, False),
])
def test_alarm_due(kind, index, stops, due):
    assert alarm_due(_alarm_leg(6), _alarm_status(kind, index), stops) is due


def test_alarm_on_a_short_ride_waits_for_the_train_to_leave():
    short_leg = _alarm_leg(2)
    assert not alarm_due(short_leg, _alarm_status("arrived", 0), 3)
    assert alarm_due(short_leg, _alarm_status("departed", 0), 3)


def test_alarm_needs_a_status_and_a_subway_leg_with_a_destination():
    leg = _alarm_leg(6)
    assert not alarm_due(leg, None, 1)
    assert not alarm_due(leg.model_copy(update={"mode": "BUS"}), _alarm_status("departed", 4), 1)
    assert not alarm_due(_alarm_leg(1), _alarm_status("departed", 0), 1)


@pytest.fixture
def alarm_manager(manager, monkeypatch):
    """A manager with one subscribed phone, driven by hand through `ride_to`."""
    tracked = JourneyManager(manager.db, manager.settings, notification_sender=FakeNotificationSender())
    tracked.db.upsert_push_subscription("https://push.example/one", "key", "auth")
    monkeypatch.setattr(tracked, "_start_tracker", lambda: None)
    monkeypatch.setattr(tracked, "_start_platform_watch", lambda: None)

    async def ride_to(index: int, status: str) -> None:
        async def located(base_url, leg, train_no):
            return LegTrainStatus(leg_index=index, status=status, station_name=leg.stations[index].name)

        monkeypatch.setattr(journey_mod, "locate_train", located)
        await tracked._realtime_update(tracked.active)
        await asyncio.sleep(0)

    tracked.ride_to = ride_to
    return tracked


def _alarm_ride(*legs: SubwayLeg) -> Itinerary:
    return Itinerary(
        total_time=600, transfer_count=len(legs) - 1, total_walk_time=0, fare=1400,
        legs=list(legs), summary=[],
    )


async def test_alarm_can_skip_transfers(alarm_manager):
    alarm_manager.db.set_alarm_settings(AlarmSettings(include_transfers=False))
    j = await alarm_manager.start_journey(_alarm_ride(_alarm_leg(4), _alarm_leg(3)))
    await alarm_manager.board("3001")
    await alarm_manager.ride_to(2, "departed")
    assert alarm_manager.notification_sender.calls == []

    await alarm_manager.alight()
    await alarm_manager.board("3002")
    await alarm_manager.ride_to(1, "departed")
    assert alarm_manager.notification_sender.calls == [(j.id, 1, "역2")]


async def test_changing_the_alarm_mid_ride_applies_at_the_next_update(alarm_manager):
    j = await alarm_manager.start_journey(_alarm_ride(_alarm_leg(6)))
    await alarm_manager.board("3001")
    await alarm_manager.ride_to(2, "departed")
    assert alarm_manager.notification_sender.calls == []

    alarm_manager.db.set_alarm_settings(AlarmSettings(stops_before=3))
    await alarm_manager.ride_to(2, "departed")
    assert alarm_manager.notification_sender.calls == [(j.id, 0, "역5")]

    alarm_manager.db.set_alarm_settings(AlarmSettings(stops_before=1))
    await alarm_manager.ride_to(4, "departed")
    assert len(alarm_manager.notification_sender.calls) == 1


async def test_missing_a_train_lets_the_next_one_alert(alarm_manager):
    db = alarm_manager.db
    j = await alarm_manager.start_journey(_alarm_ride(_alarm_leg(3)))
    await alarm_manager.board("3001")
    await alarm_manager.ride_to(1, "departed")

    await alarm_manager.missed_train()

    assert j.last_status is None  # the missed train's position must not show for the next one
    for table in ("journey_leg_notifications", "journey_leg_notification_deliveries"):
        assert db.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
    await alarm_manager.board("3002")
    await alarm_manager.ride_to(0, "departed")
    assert len(alarm_manager.notification_sender.calls) == 1
    await alarm_manager.ride_to(1, "departed")
    assert alarm_manager.notification_sender.calls == [(j.id, 0, "역2")] * 2


async def test_realtime_claims_before_nonblocking_dispatch_and_deduplicates(manager, monkeypatch):
    gate = asyncio.Event()
    sender = FakeNotificationSender(gate)
    tracked = JourneyManager(manager.db, manager.settings, notification_sender=sender)
    tracked.db.upsert_push_subscription("https://push.example/one", "key", "auth")
    monkeypatch.setattr(tracked, "_start_tracker", lambda: None)

    async def at_penultimate(base_url, leg, train_no):
        return LegTrainStatus(leg_index=1, status="departed", station_name="매봉")

    monkeypatch.setattr(journey_mod, "locate_train", at_penultimate)
    journey = await tracked.start_journey(make_itinerary())
    await tracked.board("3001")

    await tracked._realtime_update(journey)
    assert tracked.db.conn.execute(
        "SELECT COUNT(*) FROM journey_leg_notifications WHERE journey_id = ? AND leg_idx = 0",
        (journey.id,),
    ).fetchone()[0] == 1
    assert len(tracked._notification_tasks) == 1

    # The sender waits forever until released, proving the tracker did not await
    # Web Push work before returning from the realtime update.
    await asyncio.sleep(0)
    assert sender.calls == [(journey.id, 0, "도곡")]
    await tracked._realtime_update(journey)
    assert len(tracked._notification_tasks) == 1
    assert sender.calls == [(journey.id, 0, "도곡")]

    task = next(iter(tracked._notification_tasks))
    gate.set()
    await task
    assert not tracked._notification_tasks


async def test_local_timer_and_onboard_paths_claim_their_authoritative_status(manager, monkeypatch):
    sender = FakeNotificationSender()
    tracked = JourneyManager(manager.db, manager.settings, notification_sender=sender)
    tracked.db.upsert_push_subscription("https://push.example/one", "key", "auth")
    monkeypatch.setattr(tracked, "_start_tracker", lambda: None)

    local = await tracked.start_journey(make_itinerary())
    await tracked.board("3001")
    local.anchor_idx = 1
    local.anchor_phase = "segment"
    local.anchor_time = 0
    local.last_status = TrainStatus(
        train_no="3001", station_name="매봉", station_index=1, status="departed",
        lat=local.leg.stations[1].lat, lon=local.leg.stations[1].lon, updated_at=0,
    )
    tracked._local_realtime_update(local, now=1)

    timer = await tracked.start_journey(make_itinerary())
    await tracked.board(None)
    assert timer.leg_started_at is not None
    timer.leg_started_at -= 180
    await tracked._timer_update(timer)

    onboard = await tracked.start_journey(make_itinerary())
    await tracked.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="3001", line_name="3호선", terminus="도곡",
            direction_label="도곡 방면", station_name="매봉", station_index=1,
            status="departed", observed_at=1_000_000, matches_direction=True,
            is_express=False,
        )
    )
    await asyncio.sleep(0)

    assert sender.calls == [
        (local.id, 0, "도곡"),
        (timer.id, 0, "도곡"),
        (onboard.id, 0, "도곡"),
    ]
    await tracked.shutdown()


async def test_two_stop_and_transfer_legs_claim_separately_but_non_subway_never_claims(manager, monkeypatch):
    sender = FakeNotificationSender()
    tracked = JourneyManager(manager.db, manager.settings, notification_sender=sender)
    tracked.db.upsert_push_subscription("https://push.example/one", "key", "auth")
    monkeypatch.setattr(tracked, "_start_tracker", lambda: None)
    two_stop = make_itinerary()
    two_stop.legs[0].stations = two_stop.legs[0].stations[:2]
    two_stop.legs[0].end_name = "매봉"
    journey = await tracked.start_journey(two_stop)
    await tracked.board("3001")

    async def at_origin_departure(base_url, leg, train_no):
        return LegTrainStatus(leg_index=0, status="departed", station_name="양재")

    monkeypatch.setattr(journey_mod, "locate_train", at_origin_departure)
    await tracked._realtime_update(journey)

    first, second = make_itinerary().legs[0], make_itinerary().legs[0].model_copy(deep=True)
    second.start_name, second.end_name = "도곡", "서울역"
    second.stations = [
        LegStation(index=0, name="도곡", lat=37.4909, lon=127.0553),
        LegStation(index=1, name="서울역", lat=37.5535, lon=126.9728),
    ]
    transfer = await tracked.start_journey(Itinerary(
        total_time=480, transfer_count=1, total_walk_time=0, fare=1400,
        legs=[first, second], summary=["first", "second"],
    ))
    await tracked.board(None)
    assert transfer.leg_started_at is not None
    transfer.leg_started_at -= 180
    await tracked._timer_update(transfer)
    await tracked.alight()
    await tracked.board(None)
    assert transfer.leg_started_at is not None
    transfer.leg_started_at -= 180
    await tracked._timer_update(transfer)

    excluded = await tracked.start_journey(make_itinerary())
    excluded.leg.mode = "TRAIN"
    await tracked.board(None)
    assert excluded.leg_started_at is not None
    excluded.leg_started_at -= 180
    await tracked._timer_update(excluded)
    await asyncio.sleep(0)

    claimed = tracked.db.conn.execute(
        "SELECT journey_id, leg_idx FROM journey_leg_notifications ORDER BY journey_id, leg_idx"
    ).fetchall()
    assert [tuple(row) for row in claimed] == [
        (journey.id, 0), (transfer.id, 0), (transfer.id, 1),
    ]
    assert all(call[0] != excluded.id for call in sender.calls)
    await tracked.shutdown()


async def test_restart_resumes_only_existing_pending_claim_and_terminal_state_cannot_claim(manager, monkeypatch):
    gate = asyncio.Event()
    first_sender = FakeNotificationSender(gate)
    tracked = JourneyManager(manager.db, manager.settings, notification_sender=first_sender)
    tracked.db.upsert_push_subscription("https://push.example/one", "key", "auth")
    monkeypatch.setattr(tracked, "_start_tracker", lambda: None)
    journey = await tracked.start_journey(make_itinerary())
    await tracked.board("3001")
    journey.last_status = TrainStatus(
        train_no="3001", station_name="매봉", station_index=1, status="departed",
        lat=journey.leg.stations[1].lat, lon=journey.leg.stations[1].lon, updated_at=1,
    )
    tracked._claim_alarm(journey)
    await asyncio.sleep(0)
    await tracked.shutdown()

    resumed_sender = FakeNotificationSender(gate)
    resumed = JourneyManager(manager.db, manager.settings, notification_sender=resumed_sender)
    monkeypatch.setattr(resumed, "_start_tracker", lambda: None)
    resumed.resume_from_db()
    await asyncio.sleep(0)
    assert resumed_sender.calls == [(journey.id, 0, "도곡")]
    assert resumed.db.conn.execute(
        "SELECT COUNT(*) FROM journey_leg_notifications WHERE journey_id = ?",
        (journey.id,),
    ).fetchone()[0] == 1

    assert resumed.active is not None
    for terminal_state in (JourneyState.CANCELLED, JourneyState.PUSHING, JourneyState.COMPLETED):
        resumed.active.state = terminal_state
        resumed._claim_alarm(resumed.active)
    assert resumed.db.conn.execute(
        "SELECT COUNT(*) FROM journey_leg_notifications WHERE journey_id = ?",
        (journey.id,),
    ).fetchone()[0] == 1
    gate.set()
    await resumed.shutdown()


def _onboard(station_name: str, station_index: int, status: str, observed_at: int, train_no: str = "3001",
             line: str = "3호선", terminus: str = "도곡") -> OnboardTrain:
    return OnboardTrain(
        train_no=train_no, line_name=line, terminus=terminus, direction_label=f"{terminus} 방면",
        station_name=station_name, station_index=station_index, status=status,
        observed_at=observed_at, matches_direction=True, is_express=False,
    )


YANGJAE = (37.4837, 127.0354)
MAEBONG = (37.4870, 127.0468)


async def test_onboard_uses_platform_snapshots_for_origin_arrival_and_departure(manager, monkeypatch):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())
    journey.platform_snapshots.extend([
        (1000, _line3_snap("양재", "접근")), (1015, _line3_snap("양재", "도착")),
        (1030, _line3_snap("양재", "도착")), (1045, _line3_snap("양재", "출발")),
        (1060, _line3_snap("매봉", "접근")), (1075, _line3_snap("매봉", "도착")),
    ])

    await manager.begin_realtime_tracking_from_onboard(_onboard("매봉", 1, "arrived", 1075))

    points = manager.db.get_points(journey.id)
    assert TrackPoint(lat=YANGJAE[0], lon=YANGJAE[1], ts=1007, estimated=True) in points
    assert TrackPoint(lat=YANGJAE[0], lon=YANGJAE[1], ts=1037, estimated=True) in points
    assert points[-1] == TrackPoint(lat=MAEBONG[0], lon=MAEBONG[1], ts=1075, estimated=False)
    assert all(point.estimated for point in points[:-1])
    assert manager.db.get_journey(journey.id)["leg_started_at"] == 1007
    assert journey.anchor_phase == "station"
    assert len(journey.platform_snapshots) == 0


async def test_onboard_partial_snapshots_shift_schedule_for_unknown_origin_arrival(manager, monkeypatch):
    # Recording began with the train already 도착 at 양재: its arrival is unknown,
    # its departure brackets to 1007.5. Schedule (budget 120, dwell 30) from a
    # departure observed at 매봉 at 1060 puts 양재 at 910/940, so the unknown
    # arrival shifts by the same 67.5 s: 977.5.
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())
    journey.platform_snapshots.extend([
        (1000, _line3_snap("양재", "도착")), (1015, _line3_snap("양재", "출발")),
        (1030, _line3_snap("매봉", "접근")), (1045, _line3_snap("매봉", "도착")),
        (1060, _line3_snap("매봉", "출발")),
    ])

    await manager.begin_realtime_tracking_from_onboard(_onboard("매봉", 1, "departed", 1060))

    points = manager.db.get_points(journey.id)
    assert TrackPoint(lat=YANGJAE[0], lon=YANGJAE[1], ts=977, estimated=True) in points
    assert TrackPoint(lat=YANGJAE[0], lon=YANGJAE[1], ts=1007, estimated=True) in points
    # the current station keeps today's timing: arrival = observed_at - dwell
    assert TrackPoint(lat=MAEBONG[0], lon=MAEBONG[1], ts=1030, estimated=True) in points
    assert points[-1] == TrackPoint(lat=MAEBONG[0], lon=MAEBONG[1], ts=1060, estimated=False)
    assert manager.db.get_journey(journey.id)["leg_started_at"] == 977
    assert journey.anchor_phase == "segment"


async def test_onboard_ignores_snapshot_bracket_wider_than_limit(manager, monkeypatch):
    # 접근 → 도착 took 100 s between snapshots (> 45 s): arrival unknown;
    # departure brackets to 1105, schedule 1080/1110 → arrival 1075.
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())
    journey.platform_snapshots.extend([
        (1000, _line3_snap("양재", "접근")), (1100, _line3_snap("양재", "도착")),
        (1110, _line3_snap("양재", "출발")),
    ])

    await manager.begin_realtime_tracking_from_onboard(_onboard("매봉", 1, "arrived", 1200))

    points = manager.db.get_points(journey.id)
    assert TrackPoint(lat=YANGJAE[0], lon=YANGJAE[1], ts=1075, estimated=True) in points
    assert TrackPoint(lat=YANGJAE[0], lon=YANGJAE[1], ts=1105, estimated=True) in points


def _line4_snap(train_at: str, status: str) -> list[StationSnapshot]:
    return [
        StationSnapshot(
            name=name, up=[],
            dn=[TrainEntry(status=status, kind="일반", dest="서울역", no="4001")] if name == train_at else [],
        )
        for name in ("사당", "충무로", "서울역")
    ]


async def test_onboard_transfer_walk_ends_at_inferred_origin_arrival(manager, monkeypatch):
    class FakeTime:
        @staticmethod
        def time():
            return 900.0

    monkeypatch.setattr(journey_mod, "time", FakeTime)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(_transfer_itinerary())
    await manager.board(None)
    await manager.alight()
    assert journey.leg_idx == 1
    journey.platform_snapshots.extend([
        (1000, _line4_snap("사당", "접근")), (1010, _line4_snap("사당", "도착")),
        (1030, _line4_snap("사당", "도착")), (1040, _line4_snap("사당", "출발")),
    ])

    # Schedule alone would put the 사당 arrival (and the walk's end) at 1080.
    await manager.begin_realtime_tracking_from_onboard(
        _onboard("충무로", 1, "arrived", 1200, train_no="4001", line="4호선", terminus="서울역"),
    )

    # The walk ends where the next ride begins, at the inferred origin arrival.
    walk = [p.ts for p in manager.db.get_points(journey.id) if (p.lat, p.lon) in {(37.4767, 126.9813), (37.4768, 126.9817)}]
    assert 900 < walk[0] < walk[1] == 1005
    assert manager.db.get_journey(journey.id)["leg_started_at"] == 1005


async def test_resumed_snapshot_inferred_arrival_keeps_station_anchor(manager, monkeypatch):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())
    journey.platform_snapshots.extend([
        (1000, _line3_snap("양재", "접근")), (1015, _line3_snap("양재", "도착")),
        (1030, _line3_snap("양재", "출발")), (1045, _line3_snap("매봉", "접근")),
        (1060, _line3_snap("매봉", "도착")),
    ])
    await manager.begin_realtime_tracking_from_onboard(_onboard("매봉", 1, "arrived", 1060))

    resumed = JourneyManager(manager.db, manager.settings)
    monkeypatch.setattr(resumed, "_start_tracker", lambda: None)
    resumed.resume_from_db()

    assert resumed.active.anchor_idx == 1
    assert resumed.active.anchor_phase == "station"


async def test_onboard_inference_logs_inferred_and_schedule_times(manager, monkeypatch, caplog):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    journey = await manager.start_journey(make_itinerary())
    # recording began after the train reached 양재: arrival falls back, departure is observed
    journey.platform_snapshots.extend([
        (1030, _line3_snap("양재", "도착")), (1045, _line3_snap("양재", "출발")),
    ])

    with caplog.at_level("INFO", logger="app.journey"):
        await manager.begin_realtime_tracking_from_onboard(_onboard("매봉", 1, "arrived", 1075))

    # epoch 955 = 09:15:55 KST (schedule origin), 1037.5 → 09:17:17, 1007.5 → 09:16:47
    line = next(r.getMessage() for r in caplog.records if "onboard inference" in r.getMessage())
    assert "train=3001" in line
    assert "양재 arrival 09:16:47 (shifted; schedule 09:15:55)" in line
    assert "양재 departure 09:17:17 (snapshot; schedule 09:16:25)" in line


async def test_express_ride_is_tracked_to_its_real_end(manager, monkeypatch):
    """An express leg lists only its stops; the feed reports every station."""
    line = ["A", "b", "c", "D", "e", "f", "G"]
    position = {"at": "A", "status": "도착"}

    async def fake_fetch(base_url, line_id):
        return [
            StationSnapshot(
                name=name, up=[],
                dn=[TrainEntry(status=position["status"], kind="급행", dest="G", no="1")]
                if name == position["at"] else [],
            )
            for name in line
        ]

    monkeypatch.setattr("app.subway_feed.fetch_line_snapshot", fake_fetch)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    finished = []
    monkeypatch.setattr(manager, "_start_push", finished.append)
    stops = [
        LegStation(index=i, name=name, lat=37.50 + i / 100, lon=127.0)
        for i, name in enumerate(["A", "D", "G"])
    ]
    leg = SubwayLeg(
        route="수도권9호선", line_key="9호선", section_time=600,
        start_name="A", end_name="G", stations=stops,
    )
    j = await manager.start_journey(Itinerary(
        total_time=600, transfer_count=0, total_walk_time=0, fare=1400, legs=[leg], summary=["9호선"],
    ))
    await manager.board("1")

    seen = []
    for name in line[:-1]:
        position["at"] = name
        await manager._realtime_update(j)
        assert j.state == JourneyState.ON_TRAIN and not finished, name
        seen.append((j.last_status.station_index, j.last_status.status))
    assert seen == [
        (0, "arrived"), (0, "departed"), (0, "departed"),
        (1, "arrived"), (1, "departed"), (1, "departed"),
    ]

    position["at"] = "G"
    await manager._realtime_update(j)
    assert finished == [j]


async def test_snapshot_carries_line_and_timing_details(manager):
    await manager.start_journey(make_itinerary())

    snap = manager.snapshot()

    assert snap["leg"]["section_time"] == 240
    assert (snap["trip"]["legs"][0]["line_key"], snap["trip"]["legs"][0]["section_time"]) == ("3호선", 240)
    assert (snap["ended_early"], snap["merged"]) == (False, False)


async def test_stopping_early_is_remembered_across_a_restart(manager, monkeypatch):
    async def failing_push(*args, **kwargs):
        raise ReittiError("down")

    monkeypatch.setattr(journey_mod, "push_points", failing_push)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await manager.stop_and_send()
    await manager._push_task
    assert j.state == JourneyState.PUSH_FAILED
    assert manager.snapshot()["ended_early"] is True

    resumed = JourneyManager(manager.db, manager.settings)
    resumed.resume_from_db()

    assert resumed.snapshot()["ended_early"] is True


async def _finish_ride(manager, monkeypatch) -> ActiveJourney:
    async def fake_push(url, token, points, *, on_progress=None):
        return len(points)

    monkeypatch.setattr(journey_mod, "push_points", fake_push)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await manager.alight()
    await manager._push_task
    assert j.state == JourneyState.COMPLETED
    return j


async def test_merged_turns_true_only_after_a_successful_merge(manager, monkeypatch):
    await _finish_ride(manager, monkeypatch)
    outcomes = [ReittiError("down"), None]

    async def fake_commit(*args):
        outcome = outcomes.pop(0)
        if outcome:
            raise outcome

    monkeypatch.setattr(journey_mod, "commit_workbench_patch", fake_commit)
    assert manager.snapshot()["ended_early"] is False

    with pytest.raises(ReittiError):
        await manager.commit_to_timeline()
    assert manager.snapshot()["merged"] is False

    await manager.commit_to_timeline()
    assert manager.snapshot()["merged"] is True


async def test_dismiss_leaves_a_finished_journey_but_keeps_its_record(manager, monkeypatch):
    j = await _finish_ride(manager, monkeypatch)

    manager.dismiss()

    assert manager.snapshot() is None
    assert manager.db.get_journey(j.id)["state"] == "completed"


async def test_only_a_finished_journey_can_be_dismissed(manager):
    with pytest.raises(ValueError):
        manager.dismiss()
    j = await manager.start_journey(make_itinerary())
    with pytest.raises(ValueError):
        manager.dismiss()
    assert manager.active is j


# -- the recorded line follows Tmap's track ---------------------------------

# Two sharp corners close to 양재, then a long straight run with needless vertices.
CORNERED_HOP = [
    [37.4837, 127.0354], [37.4860, 127.0354], [37.4860, 127.0380],
    *[[37.4860 + 0.0010 * i / 20, 127.0380 + 0.0088 * i / 20] for i in range(1, 21)],
]


def _clock(monkeypatch, start: float):
    class Clock:
        now = start

        @staticmethod
        def time():
            return Clock.now

    monkeypatch.setattr(journey_mod, "time", Clock)
    return Clock


def test_timed_path_keeps_every_bend_when_seconds_are_short():
    timed = journey_mod._timed_path(CORNERED_HOP, 100.0, 104.0)
    assert [(lat, lon) for lat, lon, _ in timed][:3] == [tuple(p) for p in CORNERED_HOP[:3]]
    assert timed[-1] == (*CORNERED_HOP[-1], 104)
    assert len(timed) <= 5


def test_timed_path_gives_close_vertices_their_own_second():
    # three vertices within a metre would all land on the same second
    pts = [[37.0, 127.0], [37.000001, 127.0], [37.000002, 127.000001], [37.000003, 127.000003], [37.02, 127.0]]
    timed = journey_mod._timed_path(pts, 100.0, 160.0)
    assert [list(p[:2]) for p in timed] == pts
    seconds = [ts for *_, ts in timed]
    assert seconds[0] == 100 and seconds[-1] == 160
    assert len(set(seconds)) == len(pts) and seconds == sorted(seconds)
    # the crowd may also sit at the far end
    late = [ts for *_, ts in journey_mod._timed_path(pts[::-1], 100.0, 160.0)]
    assert late[-1] == 160 and len(set(late)) == len(pts) and late == sorted(late)


async def test_a_short_hop_still_records_the_corners(manager, monkeypatch):
    clock = _clock(monkeypatch, 1_000_000.0)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    j = await manager.start_journey(make_itinerary(shape=[*CORNERED_HOP, [37.4909, 127.0553]]))
    await manager.board("3001")
    clock.now += 6
    manager._log_segment(j, 1, clock.now)
    recorded = [(p.lat, p.lon) for p in manager.db.get_points(j.id)]
    assert (37.4860, 127.0354) in recorded and (37.4860, 127.0380) in recorded


async def test_stopping_between_stations_records_the_track_travelled(manager, monkeypatch):
    clock = _clock(monkeypatch, 1_000_000.0)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    monkeypatch.setattr(manager, "_start_push", lambda j: None)
    j = await manager.start_journey(make_itinerary(shape=[*CORNERED_HOP, [37.4909, 127.0553]]))
    await manager.board("3001")
    j.anchor_phase, j.anchor_time = "segment", clock.now
    clock.now += 60  # half of the 120 s hop
    await manager.stop_and_send()
    points = manager.db.get_points(j.id)
    recorded = [(p.lat, p.lon) for p in points]
    assert (37.4860, 127.0354) in recorded and (37.4860, 127.0380) in recorded
    assert points[-1].ts == 1_000_060 and points[-1].estimated
    assert 37.4860 < points[-1].lat < 37.4870  # on the straight run past the corners


async def test_onboard_start_never_overlaps_the_previous_leg(manager, monkeypatch):
    """Pressing 내렸어요 late, already on the next train, must not make the line double back."""
    clock = _clock(monkeypatch, 1_000_000.0)
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    itinerary = _transfer_itinerary()
    track = [[37.4980, 127.0277], [37.4980, 127.0000], [37.4766, 127.0000], [37.4766, 126.9816]]
    itinerary.legs[0].shape = track
    j = await manager.start_journey(itinerary)
    await manager.board(None)
    clock.now = 1_000_600.0
    await manager.alight()
    clock.now = 1_000_610.0
    await manager.begin_realtime_tracking_from_onboard(
        OnboardTrain(
            train_no="4001", line_name="4호선", terminus="서울역", direction_label="서울역 방면",
            station_name="충무로", station_index=1, status="departed", observed_at=1_000_605,
            matches_direction=True, is_express=False,
        )
    )
    first, second = (manager.db.get_points(j.id, leg_idx=leg) for leg in (0, 1))
    assert first[-1].ts < second[0].ts
    assert second[-1] == TrackPoint(lat=37.5614, lon=126.9940, ts=1_000_605, estimated=False)
    # nothing of either track or the walk between them is lost
    line = [[p.lat, p.lon] for p in (*first, *second)]
    assert line[:6] == [*track, *itinerary.legs[0].transfer_walk_shape[1:]]
    assert [37.5200, 126.9880] in [[p.lat, p.lon] for p in second]


def test_saved_tracks_cover_each_hop_in_both_directions(manager):
    itinerary = make_itinerary(shape=[*CORNERED_HOP, [37.4909, 127.0553]])
    manager.db.create_journey(itinerary, JourneyState.COMPLETED)
    assert manager.track_between("3호선", "양재", "매봉") == CORNERED_HOP
    assert manager.track_between("3호선", "매봉역", "양재") == CORNERED_HOP[::-1]
    assert manager.track_between("3호선", "양재", "도곡") == []
    assert manager.track_between("4호선", "양재", "매봉") == []


async def test_searched_routes_also_provide_saved_tracks(manager):
    assert manager.track_between("3호선", "양재", "매봉") == []
    itinerary = make_itinerary(shape=[*CORNERED_HOP, [37.4909, 127.0553]])
    manager.db.cache_route_options("양재", "3호선", "도곡", "3호선", [itinerary])
    await manager.start_journey(make_itinerary())  # a new ride looks again
    assert manager.track_between("3호선", "양재", "매봉") == CORNERED_HOP


# -- one ride, one line: nothing recorded may double back -------------------

def _off_track_itinerary() -> Itinerary:
    """A leg, a walk and a second leg whose stations sit a few metres off Tmap's track, as real ones do."""
    def leg(names, lat, lon, line, walk) -> SubwayLeg:
        shape = [[lat + 0.002 * k, lon + (0.001 if k % 4 == 1 else 0.0)] for k in range(4 * (len(names) - 1) + 1)]
        return SubwayLeg(
            route=line, line_key=line, section_time=120 * (len(names) - 1),
            start_name=names[0], end_name=names[-1], shape=shape,
            stations=[
                LegStation(index=i, name=name, lat=shape[4 * i][0] + 0.00004, lon=shape[4 * i][1] + 0.00004)
                for i, name in enumerate(names)
            ],
            transfer_walk_shape=walk, transfer_walk_time=60 if walk else 0,
        )
    walk = [[37.532, 127.0], [37.532, 127.001], [37.533, 127.001]]
    return Itinerary(
        total_time=1000, transfer_count=1, total_walk_time=60, fare=1400, summary=[],
        legs=[leg("가나다라마", 37.5, 127.0, "3호선", walk), leg("바사아자차", 37.533, 127.001, "4호선", [])],
    )


def _length_m(points) -> float:
    return sum(journey_mod._haversine_m(a[0], a[1], b[0], b[1]) for a, b in zip(points, points[1:]))


def _assert_one_way(manager, j) -> None:
    """The line drawn in time order is no longer than the track up to where it ends."""
    points = [(p.lat, p.lon) for p in manager.db.get_points(j.id)]
    track = [tuple(p) for leg in j.itinerary.legs for p in (*leg.shape, *leg.transfer_walk_shape)]
    end = min(range(len(track)), key=lambda k: journey_mod._haversine_m(*track[k], *points[-1]))
    assert _length_m(points) < _length_m(track[: end + 2]) + 100


def _onboard_leg_two(idx: int, observed_at: float, status: str = "departed") -> OnboardTrain:
    return OnboardTrain(
        train_no="4001", line_name="4호선", terminus="차", direction_label="", station_name="바사아자차"[idx],
        station_index=idx, status=status, observed_at=int(observed_at), matches_direction=True, is_express=False,
    )


@pytest.fixture
def quiet(manager, monkeypatch):
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    monkeypatch.setattr(manager, "_start_push", lambda *args, **kwargs: None)
    return manager, _clock(monkeypatch, 1_000_000.0)


async def _ride_first_leg(manager, clock):
    j = await manager.start_journey(_off_track_itinerary())
    await manager.board("3001")
    for stop in range(1, 5):
        clock.now += 120
        manager._log_segment(j, stop, clock.now)
    await manager.alight()
    return j


async def test_restart_mid_ride_continues_from_the_last_logged_stop(quiet):
    manager, clock = quiet
    j = await manager.start_journey(_off_track_itinerary())
    await manager.board("3001")
    for stop in (1, 2):
        clock.now += 120
        manager._log_segment(j, stop, clock.now)
    before = manager.db.get_points(j.id)

    manager.resume_from_db()
    resumed = manager.active
    assert resumed is not j
    assert (resumed.logged_idx, resumed.anchor_idx, resumed.last_arrival_time) == (2, 2, clock.now)
    clock.now += 60
    await manager.stop_and_send()
    assert manager.db.get_points(j.id)[: len(before)] == before
    _assert_one_way(manager, resumed)


@pytest.mark.parametrize("ridden", [0, 2])
async def test_changing_to_another_train_forgets_the_wrong_one(quiet, ridden):
    manager, clock = quiet
    j = await _ride_first_leg(manager, clock)
    clock.now += 90
    await manager.board("4000")
    for stop in range(1, ridden + 1):
        clock.now += 60
        manager._log_segment(j, stop, clock.now)
    clock.now += 30
    await manager.missed_train()
    await manager.begin_realtime_tracking_from_onboard(_onboard_leg_two(1, clock.now))
    _assert_one_way(manager, j)
    clock.now += 20
    await manager.missed_train()
    clock.now += 200
    await manager.board("4002")
    _assert_one_way(manager, j)


async def test_an_observation_older_than_the_last_logged_stop_still_makes_one_line(quiet):
    manager, clock = quiet
    j = await manager.start_journey(_off_track_itinerary())
    await manager.board("3001")
    for stop in (1, 2, 3):
        clock.now += 120
        manager._log_segment(j, stop, clock.now)
    clock.now += 2
    await manager.alight()
    clock.now += 2
    await manager.begin_realtime_tracking_from_onboard(_onboard_leg_two(3, clock.now - 15))
    _assert_one_way(manager, j)
    first, second = (manager.db.get_points(j.id, leg_idx=leg) for leg in (0, 1))
    assert first[-1].ts <= second[0].ts


async def test_a_first_ride_entered_after_the_fact_is_placed_before_the_second(quiet):
    """The app is opened only on the second train: board, alight and pick are seconds apart."""
    manager, clock = quiet
    j = await manager.start_journey(_off_track_itinerary())
    await manager.board("3001")
    clock.now += 2
    await manager.alight()
    clock.now += 2
    await manager.begin_realtime_tracking_from_onboard(_onboard_leg_two(3, clock.now - 5))
    _assert_one_way(manager, j)
    first = manager.db.get_points(j.id, leg_idx=0)
    assert set(map(tuple, j.itinerary.legs[0].shape)) <= {(p.lat, p.lon) for p in first}
    assert first[-1].ts - first[0].ts > 400  # at its scheduled length, not in two seconds


async def test_a_departed_observation_is_not_followed_by_a_step_back(quiet):
    manager, clock = quiet
    j = await _ride_first_leg(manager, clock)
    clock.now += 600
    await manager.begin_realtime_tracking_from_onboard(_onboard_leg_two(1, clock.now))
    clock.now += 60
    manager._log_segment(j, 2, clock.now)
    points = manager.db.get_points(j.id, leg_idx=1)
    assert all(b.lat > a.lat - 0.0001 for a, b in zip(points, points[1:]))  # stations sit 4 m off the track
    _assert_one_way(manager, j)


async def test_timetable_fallback_after_a_late_press_keeps_the_real_start(quiet):
    manager, clock = quiet
    j = await _ride_first_leg(manager, clock)
    clock.now += 5
    await manager.begin_realtime_tracking_from_onboard(_onboard_leg_two(3, clock.now))
    _assert_one_way(manager, j)
    j.tracking_mode = "timer"
    await manager._timer_update(j)
    assert j.last_status.station_index == 3


async def test_rebuilding_a_leg_after_a_late_press_stays_after_the_previous_one(quiet):
    manager, clock = quiet
    j = await _ride_first_leg(manager, clock)
    clock.now += 5
    await manager.begin_realtime_tracking_from_onboard(_onboard_leg_two(1, clock.now))
    clock.now += 100  # got off at the end while the tracked train was still at stop 1
    j.last_arrival_time = clock.now - 10
    assert manager._rebuild_if_train_fell_behind(j, clock.now)
    _assert_one_way(manager, j)


async def test_stopping_on_the_timetable_never_goes_behind_the_last_logged_stop(quiet):
    manager, clock = quiet
    j = await manager.start_journey(_off_track_itinerary())
    await manager.board("3001")
    for stop in (1, 2, 3):
        clock.now += 90
        manager._log_segment(j, stop, clock.now)
    j.tracking_mode = "timer"
    clock.now += 20  # 290 s of 480: the timetable says stop 2.4
    await manager.stop_and_send()
    _assert_one_way(manager, j)


def _script_feed(monkeypatch, clock, leg, *answers):
    """Drive `_tick` through (seconds later, answer) pairs.

    An answer is (stop index, status), "before" for a train still short of
    boarding, None for a feed without the train, or "down" for a failed request.
    """
    current: list = [None]

    async def locate(base_url, leg_, train_no):
        answer = current[0]
        if answer == "down":
            raise SubwayApiError("feed down")
        if answer is None:
            return None
        if answer == "before":
            return LegTrainStatus(leg_index=None, status="approaching", station_name="앞역")
        index, status = answer
        return LegTrainStatus(leg_index=index, status=status, station_name=leg.stations[index].name)

    monkeypatch.setattr(journey_mod, "locate_train", locate)

    async def play(manager, j):
        for seconds, answer in answers:
            clock.now += seconds
            current[0] = answer
            await manager._tick(j)

    return play


@pytest.fixture
def ending(manager, monkeypatch):
    """`quiet`, but the end of the last leg shows as PUSHING."""
    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    monkeypatch.setattr(manager, "_start_push", lambda j, *a, **k: setattr(j, "state", JourneyState.PUSHING))
    return manager, _clock(monkeypatch, 1_000_000.0)


async def test_a_train_leaving_the_last_stop_ends_the_leg(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await _script_feed(monkeypatch, clock, j.leg, (60, (0, "departed")), (240, (2, "departed")))(manager, j)
    assert j.state == JourneyState.PUSHING


async def test_a_feed_outage_becomes_timed_after_90_seconds(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await _script_feed(monkeypatch, clock, j.leg, (0, "down"), (5, "down"), (55, "down"))(manager, j)
    assert j.tracking_mode == "realtime"
    await _script_feed(monkeypatch, clock, j.leg, (31, "down"))(manager, j)
    assert j.tracking_mode == "timer"
    assert manager.db.get_journey(j.id)["tracking_mode"] == "timer"


async def test_a_short_outage_keeps_the_live_train(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await _script_feed(
        monkeypatch, clock, j.leg,
        (0, "down"), (30, "down"), (10, (0, "departed")), (40, "down"), (20, "down"),
    )(manager, j)
    assert j.tracking_mode == "realtime"


async def test_timed_tracking_carries_on_from_the_last_logged_stop(ending, monkeypatch):
    # The live train runs twice as fast as the 120 s a stop on the timetable.
    manager, clock = ending
    j = await manager.start_journey(_off_track_itinerary())
    await manager.board("3001")
    await _script_feed(
        monkeypatch, clock, j.leg,
        (0, (0, "departed")), (60, (1, "arrived")), (60, (2, "arrived")), (0, "down"), (91, "down"),
    )(manager, j)
    assert (j.tracking_mode, j.state) == ("timer", JourneyState.ON_TRAIN)
    assert j.last_status.station_index in (2, 3)
    await _script_feed(monkeypatch, clock, j.leg, (120, "down"), (240, "down"))(manager, j)
    assert j.leg_idx == 1  # reached the transfer on the timer
    _assert_one_way(manager, j)


async def test_an_outage_before_the_train_arrives_times_the_ride_from_now(ending, monkeypatch):
    # 600 s on the platform is far longer than the 240 s ride: counting from the tap would end it at once.
    manager, clock = ending
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await _script_feed(monkeypatch, clock, j.leg, (600, "before"), (5, "down"), (91, "down"))(manager, j)
    assert (j.tracking_mode, j.state) == ("timer", JourneyState.ON_TRAIN)
    assert j.last_status.station_index == 0


async def test_a_restart_keeps_the_moved_timetable(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await _script_feed(monkeypatch, clock, j.leg, (600, "before"), (5, "down"), (91, "down"))(manager, j)
    manager.resume_from_db()
    await manager._tick(manager.active)
    assert (manager.active.tracking_mode, manager.active.state) == ("timer", JourneyState.ON_TRAIN)


async def test_a_backward_jump_in_the_feed_keeps_one_line(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(_off_track_itinerary())
    await manager.board("3001")
    await _script_feed(
        monkeypatch, clock, j.leg,
        (90, (1, "arrived")), (30, (1, "departed")), (90, (2, "arrived")), (5, (1, "approaching")),
        (25, (2, "departed")), (240, (4, "arrived")),
    )(manager, j)
    assert j.leg_idx == 1
    _assert_one_way(manager, j)


async def test_the_alarm_still_fires_after_an_outage(alarm_manager, monkeypatch):
    clock = _clock(monkeypatch, 1_000_000.0)
    j = await alarm_manager.start_journey(_alarm_ride(_alarm_leg(5)))
    await alarm_manager.board("3001")
    play = _script_feed(monkeypatch, clock, j.leg, (0, (0, "departed")), (0, "down"), (91, "down"))
    await play(alarm_manager, j)
    assert (j.tracking_mode, alarm_manager.notification_sender.calls) == ("timer", [])
    while j.state == JourneyState.ON_TRAIN and clock.now < 1_010_000:
        clock.now += 10
        await alarm_manager._tick(j)
        await asyncio.sleep(0)
    assert alarm_manager.notification_sender.calls == [(j.id, 0, "역4")]
    alarm_manager._stop_push()


async def test_the_alarm_after_an_outage_comes_before_the_train_does(alarm_manager, monkeypatch):
    # 75 s a hop: the train leaves 역3 at 225 s and is at 역4 at 300 s, whatever the feed does.
    clock = _clock(monkeypatch, 1_000_000.0)
    j = await alarm_manager.start_journey(_alarm_ride(_alarm_leg(5)))
    await alarm_manager.board("3001")
    play = _script_feed(
        monkeypatch, clock, j.leg, (0, (0, "departed")), (75, (1, "arrived")), (5, "down"), (91, "down"),
    )
    await play(alarm_manager, j)
    while not alarm_manager.notification_sender.calls and clock.now < 1_001_000:
        clock.now += 5
        await alarm_manager._tick(j)
        await asyncio.sleep(0)
    assert 1_000_225 <= clock.now <= 1_000_240
    alarm_manager._stop_push()


async def test_an_outage_with_the_train_at_the_platform_counts_from_when_it_was_seen(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(make_itinerary())
    await manager.board("3001")
    await _script_feed(monkeypatch, clock, j.leg, (60, (0, "arrived")), (5, "down"), (91, "down"))(manager, j)
    assert (j.tracking_mode, j.leg_started_at) == ("timer", 1_000_065)


async def test_getting_off_after_an_outage_keeps_the_stops_that_were_seen(ending, monkeypatch):
    # 90 s a hop, lost at the fifth stop, off the train on time at the eighth.
    manager, clock = ending
    leg = _alarm_leg(8).model_copy(update={"section_time": 630})
    j = await manager.start_journey(_alarm_ride(leg))
    await manager.board("3001")
    await _script_feed(
        monkeypatch, clock, leg, (0, (0, "departed")), *((90, (i, "arrived")) for i in range(1, 5)),
        (5, "down"), (91, "down"),
    )(manager, j)
    seen = [p.ts for p in manager.db.get_points(j.id) if p.ts <= 1_000_360]
    while clock.now + 5 <= 1_000_630:
        clock.now += 5
        await manager._tick(j)
    if j.state == JourneyState.ON_TRAIN:  # the estimate may finish the leg itself
        await manager.alight()
    assert [p.ts for p in manager.db.get_points(j.id) if p.ts <= 1_000_360] == seen


def _gimhae_itinerary(line_key: str = "부산김해경전철") -> Itinerary:
    """공항 → 사상, the line's last stop, 120 s a hop, with a stop 4 m off the track like Tmap's."""
    names = ["공항", "서부산 유통지구", "괘법 르네시떼", "사상"]
    shape = [[35.17 - 0.001 * k, 128.95 + 0.0033 * k + (0.001 if k % 4 == 1 else 0.0)] for k in range(13)]
    leg = SubwayLeg(
        route=line_key, line_key=line_key, section_time=360, start_name=names[0], end_name=names[-1], shape=shape,
        stations=[
            LegStation(index=i, name=name, lat=shape[4 * i][0] + 0.00004, lon=shape[4 * i][1])
            for i, name in enumerate(names)
        ],
    )
    return Itinerary(total_time=360, transfer_count=0, total_walk_time=0, fare=1600, legs=[leg], summary=[])


LAST_HOP = ((10, (0, "departed")), (120, (1, "departed")), (120, (2, "departed")))


async def test_a_scheduled_train_that_ends_its_run_at_the_riders_stop_ends_the_leg(ending, monkeypatch):
    # The feed drops a timetable train the second it reaches its last stop.
    manager, clock = ending
    j = await manager.start_journey(_gimhae_itinerary())
    await manager.board("218")
    await _script_feed(monkeypatch, clock, j.leg, *LAST_HOP, (120, None))(manager, j)
    assert j.state == JourneyState.PUSHING
    points = manager.db.get_points(j.id)
    assert points[-1].ts == clock.now
    _assert_one_way(manager, j)


async def test_an_outage_on_the_last_hop_does_not_end_the_leg(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(_gimhae_itinerary())
    await manager.board("218")
    await _script_feed(monkeypatch, clock, j.leg, *LAST_HOP, (10, "down"))(manager, j)
    assert (j.state, j.tracking_mode) == (JourneyState.ON_TRAIN, "realtime")


async def test_a_scheduled_train_lost_mid_leg_becomes_timed(ending, monkeypatch):
    # As when the feed changes to the next day's timetable at midnight.
    manager, clock = ending
    j = await manager.start_journey(_gimhae_itinerary())
    await manager.board("218")
    await _script_feed(monkeypatch, clock, j.leg, (10, (0, "departed")), (5, None), (91, None))(manager, j)
    assert (j.state, j.tracking_mode) == (JourneyState.ON_TRAIN, "timer")


async def test_a_live_train_lost_on_the_last_hop_still_waits_90_seconds(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(_gimhae_itinerary("부산2호선"))
    await manager.board("2184")
    await _script_feed(monkeypatch, clock, j.leg, *LAST_HOP, (10, None))(manager, j)
    assert (j.state, j.tracking_mode) == (JourneyState.ON_TRAIN, "realtime")


async def test_boarding_a_scheduled_train_that_has_just_left(ending, monkeypatch):
    manager, clock = ending
    j = await manager.start_journey(_gimhae_itinerary())
    await manager.begin_realtime_tracking_from_onboard(OnboardTrain(
        train_no="218", line_name="부산김해경전철", terminus="사상", direction_label="사상행", station_name="공항",
        station_index=0, status="departed", observed_at=int(clock.now), matches_direction=True, is_express=False,
    ))
    await _script_feed(monkeypatch, clock, j.leg, (120, (1, "departed")), (120, (2, "departed")), (120, None))(manager, j)
    assert j.state == JourneyState.PUSHING
    _assert_one_way(manager, j)


@pytest.mark.parametrize(("line_key", "timetable"), [("부산김해경전철", True), ("동해선", True), ("부산1호선", False), ("3호선", False)])
async def test_the_snapshot_says_which_legs_run_on_a_timetable(manager, line_key, timetable):
    await manager.start_journey(_gimhae_itinerary(line_key))
    assert manager.snapshot()["leg"]["timetable"] is timetable


def _line3_from_afar(train_at: str, status: str = "도착") -> list[StationSnapshot]:
    return [
        StationSnapshot(
            name=name, up=[],
            dn=[TrainEntry(status=status, kind="일반", dest="도곡", no="3001")] if name == train_at else [],
        )
        for name in ("신사", "교대", "남부터미널", "양재", "매봉", "도곡")
    ]


@pytest.fixture
def approach_manager(manager, monkeypatch):
    """A manager whose feed is set by hand: `feed` is a snapshot, or None for an outage."""
    manager.feed = _line3_from_afar("교대")

    async def fetch(base_url, line_id):
        if manager.feed is None:
            raise SubwayApiError("down")
        return manager.feed

    monkeypatch.setattr(manager, "_start_tracker", lambda: None)
    monkeypatch.setattr(journey_mod, "fetch_line_snapshot", fetch)
    monkeypatch.setattr("app.subway_feed.fetch_line_snapshot", fetch)
    return manager


def _stops_away(manager) -> tuple[int, str] | None:
    approach = manager.snapshot()["approach"]
    return approach and (approach["stops_away"], approach["status"])


async def test_snapshot_says_where_the_boarded_train_is_until_it_leaves(approach_manager):
    manager = approach_manager
    j = await manager.start_journey(make_itinerary())
    await manager.leg_snapshot(max_age=0)
    assert _stops_away(manager) is None

    await manager.board("3001")
    assert manager.snapshot()["train"] is None
    assert manager.snapshot()["approach"] == {
        "stops_away": 2, "status": "arrived", "before": ["신사", "교대", "남부터미널"],
    }

    seen = []
    for at, status in (("남부터미널", "출발"), ("양재", "접근"), ("양재", "도착"), ("양재", "출발")):
        manager.feed = _line3_from_afar(at, status)
        await manager._tick(j)
        seen.append(_stops_away(manager))
    assert seen == [(1, "departed"), (0, "approaching"), (0, "arrived"), None]


async def test_approach_holds_while_the_feed_is_silent_then_gives_way_to_the_timer(approach_manager, monkeypatch):
    manager = approach_manager
    clock = _clock(monkeypatch, 1_000_000.0)
    j = await manager.start_journey(make_itinerary())
    await manager.leg_snapshot(max_age=0)
    await manager.board("3001")
    manager.feed = None
    await manager._tick(j)
    assert _stops_away(manager) == (2, "arrived")
    clock.now += 91
    await manager._tick(j)
    assert j.tracking_mode == "timer"
    assert _stops_away(manager) is None


async def test_approach_is_forgotten_with_the_train(approach_manager):
    manager = approach_manager
    await manager.start_journey(make_itinerary())
    await manager.leg_snapshot(max_age=0)
    await manager.board("3001")
    await manager.missed_train()
    assert _stops_away(manager) is None
    await manager.board(None)
    assert _stops_away(manager) is None


async def test_approach_never_changes_what_is_recorded(approach_manager, monkeypatch):
    manager = approach_manager

    async def ride() -> list[tuple]:
        clock = _clock(monkeypatch, 1_000_000.0)
        manager.feed = _line3_from_afar("교대")
        j = await manager.start_journey(make_itinerary())
        await manager.leg_snapshot(max_age=0)
        await manager.board("3001")
        for at, status in (("교대", "도착"), ("남부터미널", "도착"), ("양재", "접근"), ("양재", "출발"), ("매봉", "도착")):
            clock.now += 60
            manager.feed = _line3_from_afar(at, status)
            await manager._tick(j)
        return [(p.lat, p.lon, p.ts, p.estimated) for p in manager.db.get_points(j.id)]

    recorded = await ride()
    assert recorded[0][:3] == (37.4837, 127.0354, 1_000_000)
    monkeypatch.setattr(journey_mod, "approach_from_snapshot", lambda *_: None)
    monkeypatch.setattr("app.subway_feed.approach_from_snapshot", lambda *_: None)
    assert await ride() == recorded
