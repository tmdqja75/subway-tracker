import json
from pathlib import Path

import httpx
import pytest
import respx

from app import subway_feed
from app.subway_feed import SubwayApiError, TrainEntry, _stations_between, _step, fetch_line_snapshot


@respx.mock
async def test_fetch_line_snapshot_parses_stations_and_trains():
    respx.get("http://subway.test/subway/seoul", params={"lineId": "6"}).mock(
        return_value=httpx.Response(
            200,
            json={
                "isTimeTable": False,
                "data": [
                    {"stn": "역촌", "up": [], "dn": []},
                    {
                        "stn": "불광",
                        "up": [{"status": "출발", "type": "급행", "dest": "응암순환", "no": "6142"}],
                        "dn": [],
                    },
                ],
            },
        )
    )

    snapshot = await fetch_line_snapshot("http://subway.test", "6")

    assert [s.name for s in snapshot] == ["역촌", "불광"]
    assert snapshot[1].up == [TrainEntry(status="출발", kind="급행", dest="응암순환", no="6142")]
    assert snapshot[1].dn == []


@respx.mock
async def test_fetch_line_snapshot_retries_once_on_malformed_json():
    route = respx.get("http://subway.test/subway/seoul", params={"lineId": "1"})
    route.side_effect = [
        httpx.Response(200, content=b'{"data": [{"stn": "\x01broken'),
        httpx.Response(200, json={"isTimeTable": False, "data": [{"stn": "연천", "up": [], "dn": []}]}),
    ]

    snapshot = await fetch_line_snapshot("http://subway.test", "1")

    assert [s.name for s in snapshot] == ["연천"]
    assert route.call_count == 2


@respx.mock
async def test_fetch_line_snapshot_raises_after_two_failures():
    route = respx.get("http://subway.test/subway/seoul", params={"lineId": "1"})
    route.mock(return_value=httpx.Response(200, content=b'{"data": [{"stn": "\x01broken'))

    with pytest.raises(SubwayApiError):
        await fetch_line_snapshot("http://subway.test", "1")

    assert route.call_count == 2


@respx.mock
async def test_fetch_busan_line_uses_the_busan_address():
    route = respx.get("http://subway.test/subway/busan", params={"lineId": "1"}).mock(
        return_value=httpx.Response(200, json={"isTimeTable": False, "data": [{"stn": "노포", "up": [], "dn": []}]})
    )

    snapshot = await fetch_line_snapshot("http://subway.test", "busan/1")

    assert [s.name for s in snapshot] == ["노포"]
    assert route.call_count == 1


@respx.mock
async def test_an_unconfirmed_arrival_counts_as_arrived():
    # Naver last heard "approaching" and now predicts the platform; the feed writes "???".
    respx.get("http://subway.test/subway/busan").mock(
        return_value=httpx.Response(200, json={"isTimeTable": False, "data": [
            {"stn": "신장림", "up": [], "dn": [{"status": "???", "type": "일반", "dest": "노포", "no": "2194"}]},
        ]})
    )

    snapshot = await fetch_line_snapshot("http://subway.test", "busan/1")

    assert snapshot[0].dn[0].status == "도착"


def _entry(no: str, status: str | None) -> dict:
    return {"no": no, "type": "일반", "status": status, "dest": "끝"}


async def _parsed(is_timetable: bool, **trains) -> dict[str, tuple[list, list]]:
    """Fetch a line 가-나-다 with `trains` as {stop: (up, dn)}; {stop: (up, dn)} of (no, status) back."""
    data = [{"stn": name, "up": trains.get(name, ([], []))[0], "dn": trains.get(name, ([], []))[1]} for name in "가나다"]
    with respx.mock:
        respx.get("http://subway.test/subway/busan").mock(
            return_value=httpx.Response(200, json={"isTimeTable": is_timetable, "data": data}))
        snapshot = await fetch_line_snapshot("http://subway.test", "busan/102")
    return {s.name: ([(t.no, t.status) for t in s.up], [(t.no, t.status) for t in s.dn]) for s in snapshot}


@pytest.mark.parametrize("status", ["접근", None])
async def test_a_timetable_train_on_its_way_has_left_the_previous_stop(status):
    # The feed lists it at the next stop for the whole hop; "접근" there would count as having reached it.
    assert await _parsed(True, 나=([_entry("218", status)], [_entry("219", status)])) == {
        "가": ([], [("219", "출발")]), "나": ([], []), "다": ([("218", "출발")], []),
    }


async def test_a_timetable_train_with_no_previous_stop_is_standing_there():
    assert await _parsed(True, 가=([], [_entry("219", None)]), 다=([_entry("218", None)], [])) == {
        "가": ([], [("219", "도착")]), "나": ([], []), "다": ([("218", "도착")], []),
    }


async def test_a_timetable_train_at_a_platform_stays_there():
    parsed = await _parsed(True, 나=([], [_entry("219", "도착")]))
    assert parsed["나"] == ([], [("219", "도착")])


async def test_live_answers_are_not_shifted():
    parsed = await _parsed(False, 나=([], [_entry("219", "접근")]))
    assert parsed["나"] == ([], [("219", "접근")])


@pytest.mark.parametrize("line_id", ["101", "102"])
@respx.mock
async def test_recorded_timetable_answers_lose_no_train(line_id):
    answer = json.loads((Path(__file__).resolve().parent.parent / "docs/api-samples/subway-busan-lines.json").read_text())[line_id]
    assert answer["isTimeTable"] is True
    listed = sorted(t["no"] for stop in answer["data"] for t in (*stop["up"], *stop["dn"]))
    respx.get("http://subway.test/subway/busan").mock(return_value=httpx.Response(200, json=answer))

    snapshot = await fetch_line_snapshot("http://subway.test", f"busan/{line_id}")

    trains = [t for stop in snapshot for t in (*stop.up, *stop.dn)]
    assert listed and sorted(t.no for t in trains) == listed
    assert {t.status for t in trains} <= {"도착", "출발"}


def test_step_is_plain_increment_for_non_looping_lines():
    assert _step("3호선", 5, 1) == 6
    assert _step("3호선", 5, -1) == 4


def test_step_wraps_line_2_main_loop_at_both_seams():
    # Verified live: dn past index 42 (뚝섬) wraps to 0 (성수); up past 0 wraps to 42.
    assert _step("2호선", 42, 1) == 0
    assert _step("2호선", 0, -1) == 42
    # A branch station (index > 42) never wraps.
    assert _step("2호선", 47, 1) == 48


def test_step_wraps_line_6_loop_reentry():
    # Verified live: up past index 0 (역촌) re-enters at 5 (응암), continuing as dn.
    assert _step("6호선", 0, -1) == 5
    # dn direction inside the loop block is a plain increment.
    assert _step("6호선", 2, 1) == 3


def test_stations_between_counts_hops_in_direction():
    assert _stations_between("3호선", 5, 5, 1) == 0
    assert _stations_between("3호선", 5, 8, 1) == 3
    assert _stations_between("3호선", 8, 5, 1) is None  # wrong direction, unreachable


def test_stations_between_counts_through_line_2_wrap():
    # From index 40, dn-ward to index 2 must cross the 42->0 seam:
    # 40->41 (1) ->42 (2) ->0 (3, wrap) ->1 (4) ->2 (5).
    assert _stations_between("2호선", 40, 2, 1) == 5


from app.models import LegStation, SubwayLeg
from app.subway_feed import StationSnapshot, _leg_direction, _leg_station_indices, _train_bucket


def _snap(*names: str) -> list[StationSnapshot]:
    return [StationSnapshot(name=n, up=[], dn=[]) for n in names]


def _leg(line_key: str, *names: str) -> SubwayLeg:
    return SubwayLeg(
        route=f"수도권{line_key}",
        line_key=line_key,
        section_time=60 * (len(names) - 1),
        start_name=names[0],
        end_name=names[-1],
        stations=[LegStation(index=i, name=n, lat=0.0, lon=0.0) for i, n in enumerate(names)],
    )


def test_leg_station_indices_resolves_plain_names():
    snapshot = _snap("연천", "전곡", "청량리", "구로")
    leg = _leg("1호선", "전곡", "청량리", "구로")

    assert _leg_station_indices(snapshot, leg) == [1, 2, 3]


def test_leg_station_indices_returns_none_for_unresolvable_name():
    snapshot = _snap("연천", "전곡")
    leg = _leg("1호선", "전곡", "없는역")

    assert _leg_station_indices(snapshot, leg) == [1, None]


def test_leg_station_indices_disambiguates_line_2_branch_junction():
    # 성수 appears twice: index 0 (main loop) and index 6 (지선 branch start).
    snapshot = _snap("성수", "건대입구", "뚝섬", "x", "y", "z", "성수 (지선)", "용답", "신설동")
    leg = _leg("2호선", "성수 (지선)", "용답", "신설동")

    assert _leg_station_indices(snapshot, leg) == [6, 7, 8]


def test_leg_direction_detects_dn_and_up():
    snapshot = _snap("A", "B", "C")

    assert _leg_direction("3호선", [0, 1]) == 1
    assert _leg_direction("3호선", [2, 1]) == -1


def test_leg_direction_chooses_the_direct_line_2_loop_direction():
    # Both directions can eventually reach any main-loop station. The rider's
    # next stop must use the direct hop, not the first direction checked.
    assert _leg_direction("2호선", [10, 9]) == -1
    assert _leg_direction("2호선", [10, 12]) == 1


def test_leg_direction_resolves_across_a_skipped_express_stop():
    # 급행 leg.stations holds only actual stops, so an express leg from
    # 고속터미널(idx 0) to 신논현(idx 2) skips 사평(idx 1) entirely — journey
    # #124 showed no boardable trains because this used to require indices
    # exactly one hop apart.
    assert _leg_direction("9호선", [0, 2]) == 1
    assert _leg_direction("9호선", [2, 0]) == -1


def test_leg_direction_none_when_target_unreachable():
    # idx 47 sits on line 2's branch; forward from main-loop idx 5 wraps at
    # the 42->0 seam before ever reaching it, and backward from 5 only goes
    # further negative — unreachable in either direction.
    assert _leg_direction("2호선", [5, 47]) is None


def test_leg_direction_none_when_first_station_unresolved():
    assert _leg_direction("3호선", [None, 1]) is None


def test_train_bucket_swaps_direction_only_for_line_2():
    station = StationSnapshot(
        name="A",
        up=[TrainEntry(status="도착", kind="일반", dest="up", no="up")],
        dn=[TrainEntry(status="도착", kind="일반", dest="dn", no="dn")],
    )

    assert _train_bucket("2호선", station, 1) == station.up
    assert _train_bucket("2호선", station, -1) == station.dn
    assert _train_bucket("3호선", station, 1) == station.dn
    assert _train_bucket("3호선", station, -1) == station.up


from app.subway_feed import locate_train


def _payload(*stations: tuple[str, list[dict], list[dict]]) -> dict:
    return {
        "isTimeTable": False,
        "data": [{"stn": name, "up": up, "dn": dn} for name, up, dn in stations],
    }


@respx.mock
async def test_locate_train_returns_leg_relative_index_and_status(monkeypatch):
    monkeypatch.setattr("app.subway_feed.LINE_KEY_TO_API_ID", {"3호선": "3"})
    respx.get("http://subway.test/subway/seoul", params={"lineId": "3"}).mock(
        return_value=httpx.Response(
            200,
            json=_payload(
                ("원점역", [], []),
                ("중간역", [], [{"status": "도착", "type": "일반", "dest": "종점역", "no": "3001"}]),
                ("종점역", [], []),
            ),
        )
    )
    leg = _leg("3호선", "원점역", "중간역", "종점역")

    result = await locate_train("http://subway.test", leg, "3001")

    assert result.leg_index == 1
    assert result.status == "arrived"
    assert result.station_name == "중간역"


@respx.mock
async def test_locate_train_returns_none_when_train_not_in_feed(monkeypatch):
    monkeypatch.setattr("app.subway_feed.LINE_KEY_TO_API_ID", {"3호선": "3"})
    respx.get("http://subway.test/subway/seoul", params={"lineId": "3"}).mock(
        return_value=httpx.Response(200, json=_payload(("원점역", [], []), ("종점역", [], [])))
    )
    leg = _leg("3호선", "원점역", "종점역")

    assert await locate_train("http://subway.test", leg, "no-such-train") is None


@respx.mock
async def test_locate_train_marks_leg_index_none_when_outside_leg_span(monkeypatch):
    monkeypatch.setattr("app.subway_feed.LINE_KEY_TO_API_ID", {"3호선": "3"})
    respx.get("http://subway.test/subway/seoul", params={"lineId": "3"}).mock(
        return_value=httpx.Response(
            200,
            json=_payload(
                ("이전역", [], [{"status": "출발", "type": "일반", "dest": "종점역", "no": "3001"}]),
                ("원점역", [], []),
                ("종점역", [], []),
            ),
        )
    )
    leg = _leg("3호선", "원점역", "종점역")

    result = await locate_train("http://subway.test", leg, "3001")

    assert result.leg_index is None
    assert result.status == "departed"


@respx.mock
async def test_locate_train_marks_leg_index_none_when_train_has_run_past_the_leg(monkeypatch):
    # The train is a real, resolvable distance from boarding_idx (not
    # "unreachable" like the previous test) but that distance overshoots
    # the leg's own final station — it must not come back as an in-bounds
    # index, which would make journey.py index past the end of leg.stations.
    monkeypatch.setattr("app.subway_feed.LINE_KEY_TO_API_ID", {"3호선": "3"})
    respx.get("http://subway.test/subway/seoul", params={"lineId": "3"}).mock(
        return_value=httpx.Response(
            200,
            json=_payload(
                ("원점역", [], []),
                ("종점역", [], []),
                ("다음역", [], [{"status": "도착", "type": "일반", "dest": "다다음역", "no": "3001"}]),
            ),
        )
    )
    leg = _leg("3호선", "원점역", "종점역")  # only 2 stations; index 2 is past it

    result = await locate_train("http://subway.test", leg, "3001")

    assert result.leg_index is None
    assert result.status == "arrived"


from app.subway_feed import (
    _parse_snapshot,
    arrivals_from_snapshot,
    boarding_context_from_snapshot,
    onboard_candidates_from_snapshot,
)


def test_arrivals_ranks_by_exact_stations_away():
    snapshot = _parse_snapshot(_payload(
                ("A", [], [{"status": "출발", "type": "일반", "dest": "D", "no": "far"}]),
                ("B", [], [{"status": "도착", "type": "급행", "dest": "D", "no": "near"}]),
                ("C", [], []),
                ("D", [], []),
            ))
    leg = _leg("3호선", "C", "D")

    trains = arrivals_from_snapshot(snapshot, leg)

    assert [t.train_no for t in trains] == ["near", "far"]
    assert [t.stations_away for t in trains] == [1, 2]
    assert [t.status for t in trains] == ["arrived", "departed"]
    assert trains[0].is_express is True
    assert trains[0].stations_away_estimated is False
    assert trains[0].eta_seconds == 0


def test_arrivals_line_2_uses_the_swapped_up_bucket():
    snapshot = _parse_snapshot(_payload(
                ("A", [{"status": "출발", "type": "일반", "dest": "C", "no": "line2-forward"}], []),
                ("B", [], []),
                ("C", [], []),
            ))
    leg = _leg("2호선", "B", "C")

    trains = arrivals_from_snapshot(snapshot, leg)

    assert [train.train_no for train in trains] == ["line2-forward"]


def test_arrivals_excludes_departed_from_boarding_station_and_opposite_direction():
    snapshot = _parse_snapshot(_payload(
                ("A", [], []),
                (
                    "B",
                    [{"status": "도착", "type": "일반", "dest": "A", "no": "opposite"}],
                    [{"status": "출발", "type": "일반", "dest": "D", "no": "already-left"}],
                ),
                ("C", [], []),
            ))
    leg = _leg("3호선", "B", "C")

    trains = arrivals_from_snapshot(snapshot, leg)

    assert trains == []


def test_arrivals_offers_terminal_train_that_will_turn_back():
    """At a line end, the feed can still label the arriving train inbound.

    It is boardable after it turns around, so it must not be hidden merely
    because it is in the direction-opposite bucket at the boarding station.
    """
    snapshot = _parse_snapshot(_payload(
                (
                    "신사",
                    [{"status": "도착", "type": "일반", "dest": "신사", "no": "4"}],
                    [],
                ),
                ("논현", [], []),
                ("신논현", [], []),
            ))
    leg = _leg("신분당선", "신사", "논현", "신논현")

    trains = arrivals_from_snapshot(snapshot, leg)

    assert [train.train_no for train in trains] == ["4"]
    assert trains[0].direction_label == "회차 후 신논현 방면"
    assert trains[0].arrival_msg == "회차 준비 중"
    assert trains[0].status == "arrived"
    assert trains[0].stations_away == 0


def test_boarding_context_returns_stations_before_boarding_farthest_to_nearest():
    snapshot = _parse_snapshot(_payload(
                ("W", [], []), ("X", [], []), ("Y", [], []),
                ("Z", [], []), ("A", [], []), ("B", [], []),
            ))
    leg = _leg("3호선", "Z", "A", "B")  # boarding at Z, travelling dn (Z -> A -> B)

    context = boarding_context_from_snapshot(snapshot, leg)

    assert context == ["W", "X", "Y"]


def test_boarding_context_line_2_does_not_repeat_the_forward_leg():
    """A Line 2 loop can reach the next station in both directions.

    The context before 왕십리 must come from 한양대/뚝섬, not from the leg's
    own upcoming 상왕십리/신당/동대문역사문화공원 stations.
    """
    names = [f"역{i}" for i in range(43)]
    names[7:14] = ["동대문역사문화공원", "신당", "상왕십리", "왕십리", "한양대", "뚝섬", "성수"]
    snapshot = _parse_snapshot(_payload(*[(name, [], []) for name in names]))
    leg = _leg("2호선", "왕십리", "상왕십리", "신당", "동대문역사문화공원")

    context = boarding_context_from_snapshot(snapshot, leg)

    assert context == ["성수", "뚝섬", "한양대"]


def test_boarding_context_truncates_near_the_line_start():
    snapshot = _parse_snapshot(_payload(("X", [], []), ("Y", [], []), ("Z", [], []), ("A", [], [])))
    leg = _leg("3호선", "Y", "Z", "A")  # only X exists before Y

    context = boarding_context_from_snapshot(snapshot, leg)

    assert context == ["X"]


def test_onboard_candidates_includes_interior_arrived_and_departed_origin():
    snapshot = _parse_snapshot(_payload(
                ("A", [], [{"status": "출발", "type": "일반", "dest": "D", "no": "left-origin"}]),
                ("B", [], [{"status": "도착", "type": "일반", "dest": "D", "no": "interior"}]),
                ("C", [], []),
                ("D", [], []),
            ))
    leg = _leg("3호선", "A", "B", "C", "D")

    candidates = onboard_candidates_from_snapshot(snapshot, leg, now=1_000)

    assert {c.train_no: c.station_index for c in candidates} == {"left-origin": 0, "interior": 1}
    assert all(c.observed_at == 1_000 for c in candidates)


def test_onboard_candidates_excludes_at_origin_arrived_and_at_or_past_alighting():
    snapshot = _parse_snapshot(_payload(
                ("A", [], [{"status": "도착", "type": "일반", "dest": "D", "no": "at-origin"}]),
                ("B", [], []),
                ("C", [], [{"status": "출발", "type": "일반", "dest": "D", "no": "at-penultimate"}]),
                ("D", [], [{"status": "도착", "type": "일반", "dest": "D", "no": "at-alighting"}]),
            ))
    leg = _leg("3호선", "A", "B", "C", "D")

    candidates = onboard_candidates_from_snapshot(snapshot, leg, now=1_000)

    assert [c.train_no for c in candidates] == ["at-penultimate"]


def test_onboard_candidates_line_2_uses_the_swapped_up_bucket():
    snapshot = _parse_snapshot(_payload(
                ("A", [], []),
                ("B", [{"status": "도착", "type": "일반", "dest": "D", "no": "line2-onboard"}], []),
                ("C", [], []),
                ("D", [], []),
            ))
    leg = _leg("2호선", "A", "B", "C", "D")

    candidates = onboard_candidates_from_snapshot(snapshot, leg, now=1_000)

    assert [candidate.train_no for candidate in candidates] == ["line2-onboard"]




def test_arrivals_from_snapshot_needs_no_network():
    snapshot = _parse_snapshot(_payload(
        ("A", [], [{"status": "출발", "type": "일반", "dest": "D", "no": "far"}]),
        ("B", [], [{"status": "도착", "type": "급행", "dest": "D", "no": "near"}]),
        ("C", [], []),
        ("D", [], []),
    ))

    trains = arrivals_from_snapshot(snapshot, _leg("3호선", "C", "D"))

    assert [t.train_no for t in trains] == ["near", "far"]


def test_onboard_candidates_from_snapshot_stamps_given_now():
    snapshot = _parse_snapshot(_payload(
        ("A", [], []),
        ("B", [], [{"status": "도착", "type": "일반", "dest": "C", "no": "x"}]),
        ("C", [], []),
    ))

    [candidate] = onboard_candidates_from_snapshot(snapshot, _leg("3호선", "A", "B", "C"), now=1_234.9)

    assert (candidate.train_no, candidate.station_index, candidate.observed_at) == ("x", 1, 1_234)


def test_boarding_context_from_snapshot_lists_preceding_stations():
    snapshot = _parse_snapshot(_payload(("P1", [], []), ("P2", [], []), ("A", [], []), ("B", [], [])))

    assert boarding_context_from_snapshot(snapshot, _leg("3호선", "A", "B")) == ["P1", "P2"]


EXPRESS_LINE = ["A", "b", "c", "D", "e", "f", "G"]  # an express stops at A, D, G


def _train_at(name: str, status: str = "도착") -> list[StationSnapshot]:
    return [
        StationSnapshot(
            name=n, up=[],
            dn=[TrainEntry(status=status, kind="급행", dest="G", no="1")] if n == name else [],
        )
        for n in EXPRESS_LINE
    ]


@pytest.mark.parametrize(("at", "index", "status", "station"), [
    ("A", 0, "arrived", "A"), ("b", 0, "departed", "A"), ("c", 0, "departed", "A"),
    ("D", 1, "arrived", "D"), ("e", 1, "departed", "D"), ("f", 1, "departed", "D"),
    ("G", 2, "arrived", "G"),
])
async def test_locate_train_matches_express_positions_to_planned_stops(monkeypatch, at, index, status, station):
    async def fake(*_):
        return _train_at(at)

    monkeypatch.setattr(subway_feed, "fetch_line_snapshot", fake)

    found = await subway_feed.locate_train("", _leg("9호선", "A", "D", "G"), "1")

    assert (found.leg_index, found.status, found.station_name) == (index, status, station)


def test_onboard_candidates_place_an_express_between_planned_stops():
    (train,) = onboard_candidates_from_snapshot(_train_at("e"), _leg("9호선", "A", "D", "G"), now=1)

    assert (train.station_index, train.status, train.station_name) == (1, "departed", "D")


def test_arrivals_include_every_approaching_train():
    at = {"S0": "5", "S2": "4", "S3": "3", "S5": "2", "S6": "1"}
    snapshot = [
        StationSnapshot(
            name=name, up=[],
            dn=[TrainEntry(status="도착", kind="일반", dest="S8", no=at[name])] if name in at else [],
        )
        for name in (f"S{i}" for i in range(9))
    ]

    trains = arrivals_from_snapshot(snapshot, _leg("4호선", "S7", "S8"))

    assert [(t.train_no, t.stations_away) for t in trains] == [
        ("1", 1), ("2", 2), ("3", 4), ("4", 5), ("5", 7),
    ]


def _line_2(**train_at: int) -> list[StationSnapshot]:
    """Main loop 0..42 plus a branch from 43; trains run in the +1 direction ("up")."""
    return [
        StationSnapshot(
            name=f"역{i}",
            up=[TrainEntry("도착", "일반", "성수", no) for no, idx in train_at.items() if idx == i],
            dn=[TrainEntry("도착", "일반", "성수", f"dn-{no}") for no, idx in train_at.items() if idx == i],
        )
        for i in range(47)
    ]


def test_loop_line_does_not_list_trains_already_ahead():
    trains = arrivals_from_snapshot(_line_2(behind=8, ahead=12), _leg("2호선", "역10", "역11"))

    assert [t.train_no for t in trains] == ["behind"]


def test_loop_line_does_not_list_branch_trains():
    trains = arrivals_from_snapshot(_line_2(behind=12, branch=45), _leg("2호선", "역10", "역9"))

    assert [t.train_no for t in trains] == ["dn-behind"]


def _approach(snapshot, leg, train_no):
    found = subway_feed.approach_from_snapshot(snapshot, leg, train_no)
    return found and (found.stops_away, found.status, found.before)


@pytest.mark.parametrize(("at", "raw", "expected"), [
    ("A", "출발", (4, "departed", ["A", "b", "c", "D"])),  # the line starts here: no stop behind it
    ("c", "도착", (2, "arrived", ["b", "c", "D"])),
    ("e", "접근", (0, "approaching", ["b", "c", "D"])),
    ("e", "도착", (0, "arrived", ["b", "c", "D"])),
    ("e", "출발", None),  # left boarding
    ("f", "도착", None),
])
def test_approach_places_a_train_until_it_leaves_boarding(at, raw, expected):
    assert _approach(_train_at(at, raw), _leg("4호선", "e", "f", "G"), "1") == expected


def test_approach_counts_every_station_an_express_passes():
    snapshot = _train_at("b")
    assert _approach(snapshot, _leg("9호선", "D", "G"), "1") == (2, "arrived", ["A", "b", "c"])
    assert _approach(snapshot, _leg("9호선", "D", "G"), "other") is None


def test_approach_on_the_loop_line_crosses_its_seam():
    snapshot = _line_2(behind=41, ahead=5)
    leg = _leg("2호선", "역1", "역2")
    assert _approach(snapshot, leg, "behind") == (3, "arrived", ["역40", "역41", "역42", "역0"])
    assert _approach(snapshot, leg, "ahead") is None


@pytest.mark.parametrize(("at", "raw", "leg_index", "stops_away"), [
    ("c", "도착", None, 2), ("e", "접근", 0, 0), ("e", "출발", 0, None), ("f", "도착", 1, None),
])
async def test_locate_train_says_how_far_off_boarding_it_is(monkeypatch, at, raw, leg_index, stops_away):
    async def fake(*_):
        return _train_at(at, raw)

    monkeypatch.setattr(subway_feed, "fetch_line_snapshot", fake)

    found = await subway_feed.locate_train("", _leg("4호선", "e", "f", "G"), "1")

    assert found.leg_index == leg_index
    assert (found.approach and found.approach.stops_away) == stops_away
