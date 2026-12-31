# Busan Subway Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Busan's six rail lines can be searched, ridden and logged to Reitti like Seoul's, with live trains on lines 1 to 4 and timetable trains on 동해선 and 부산김해경전철.

**Architecture:** Busan lines are more entries in the tables Seoul already uses: line key to feed ID, and station rows. The feed parser turns timetable answers into the tracker's own statuses, so everything after parsing is shared. Tracking gets two fixes that Seoul shares. The frontend gets line colors and a `timetable` flag on the leg.

**Tech Stack:** Python 3.12, FastAPI, SQLite, pytest + respx; Next.js, TypeScript, Vitest, Playwright. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-31-busan-subway-design.md`

## Global Constraints

- Work only in the worktree `.claude/worktrees/busan-subway`, branch `feat/busan-subway`. The live app reads `data/` in the main checkout: never edit files there.
- Local commits are allowed. Do not push, open a PR, merge, or touch the live app or live Reitti without the rider's go-ahead.
- The subway feed (`~/Documents/server/subway`) is not changed.
- Line keys are Tmap's names, exactly: `부산1호선`, `부산2호선`, `부산3호선`, `부산4호선`, `동해선`, `부산김해경전철`.
- Seoul behaves as before except for the leg-end and feed-outage changes in Task 3.
- Compare station names only through `normalize_name`.
- Tests never call Tmap, Naver or the feed. Tmap is metered: make only the searches Task 2 lists.
- Exact copy: `시간표 기준 · 실제와 다를 수 있어요`, `열차 없이 탑승`.
- No city setting, switch or abstraction.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. Typing `좌천` without picking: Busan has two, 1호선 and 동해선, about 30 km apart. Ask, do not guess. (Task 2)
2. The feed goes down while the rider still waits for the chosen train: timed tracking starts from now, not from the earlier 탑승 tap. (Task 3)
3. A train number vanishes mid-leg, as when the feed switches timetable at midnight: the ride becomes timed and does not end. (Task 5)
4. The rider at 사상 picks a scheduled train that has just left: the ride starts and logs one clean line. (Task 5)
5. A transfer from a live line to a timetable line: the label and the extra menu item appear only on the second leg. (Task 6)

## Setup (once, before Task 1)

- [ ] Run `uv sync` and `(cd frontend && npm ci)` in parallel.
- [ ] Copy the git-ignored fonts from the main checkout: `cp ../../../frontend/public/fonts/*.woff2 frontend/public/fonts/`.
- [ ] Baseline: `uv run pytest -q` shows 299 passed; `cd frontend && npm test` shows 266 passed.

---

### Task 1: Busan lines and their feed address

**Files:**
- Modify: `app/lines.py`, `app/subway_feed.py` (`fetch_line_snapshot`, `_parse_snapshot`, `_parse_entries`)
- Test: `tests/test_lines.py`, `tests/test_subway_feed.py`

**Interfaces:**
- Produces, in `app/lines.py`:
  - `LINE_KEY_TO_API_ID` gains `"부산1호선": "busan/1"` … `"부산4호선": "busan/4"`. An ID may start with `<city>/`; without it the city is `seoul`.
  - `TIMETABLE_LINES: frozenset[str] = frozenset({"동해선", "부산김해경전철"})`. These get feed IDs only in Task 5.
  - `BUSAN_LINES: frozenset[str]`: all six line keys.
  - `tmap_route_to_line_key` returns the name itself for all six.
- `fetch_line_snapshot(base_url: str, line_id: str)` keeps its signature. It requests `{base_url}/subway/{city}` with `lineId` set to the part after the slash.

- [ ] **Step 1: Write the failing tests**

```python
# tests/test_lines.py: add the four "busan/N" entries to the expected dict in the first test, then:
@pytest.mark.parametrize("route", ["부산1호선", "부산2호선", "부산3호선", "부산4호선", "동해선", "부산김해경전철"])
def test_busan_routes_keep_tmaps_name(route):
    assert tmap_route_to_line_key(route) == route
    assert route in BUSAN_LINES


def test_busan_and_seoul_line_1_are_different_lines():
    assert tmap_route_to_line_key("수도권1호선") == "1호선"
    assert LINE_KEY_TO_API_ID["1호선"] != LINE_KEY_TO_API_ID["부산1호선"]
    assert "1호선" not in BUSAN_LINES
```

```python
# tests/test_subway_feed.py
@respx.mock
async def test_fetch_busan_line_uses_the_busan_address():
    route = respx.get("http://subway.test/subway/busan", params={"lineId": "1"}).mock(
        return_value=httpx.Response(200, json={"isTimeTable": False, "data": [{"stn": "노포", "up": [], "dn": []}]}))
    assert [s.name for s in await fetch_line_snapshot("http://subway.test", "busan/1")] == ["노포"]
    assert route.call_count == 1


@respx.mock
async def test_an_unconfirmed_arrival_counts_as_arrived():
    # Naver: last heard approaching, now predicted at the platform; the feed writes "???"
    respx.get("http://subway.test/subway/busan").mock(return_value=httpx.Response(200, json={"isTimeTable": False, "data": [
        {"stn": "신장림", "up": [], "dn": [{"status": "???", "type": "일반", "dest": "노포", "no": "2194"}]}]}))
    snapshot = await fetch_line_snapshot("http://subway.test", "busan/1")
    assert snapshot[0].dn[0].status == "도착"
```

- [ ] **Step 2:** Run `uv run pytest tests/test_lines.py tests/test_subway_feed.py -q`. Expected: the new tests fail (import error for `BUSAN_LINES`, wrong URL, `???`).
- [ ] **Step 3:** Implement as described in Interfaces. Map `???` to `도착` in `_parse_entries`.
- [ ] **Step 4:** Run the same command, then `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5:** Commit: `feat: follow Busan lines 1 to 4 on the live feed`.

---

### Task 2: Busan stations in search

**Files:**
- Modify: `data/stations.csv` (append), `app/stations.py`, `app/api.py` (`_resolve_station`)
- Create: `docs/api-samples/tmap-busan-routes.json`, `docs/api-samples/subway-busan-lines.json`
- Test: `tests/test_stations.py`, `tests/test_api_routes.py`, `tests/test_tmap.py`

**Interfaces:**
- Consumes: `BUSAN_LINES`, `tmap_route_to_line_key` (Task 1).
- Produces:
  - 158 CSV rows after the Seoul rows, with `호선` equal to the line key and `역사_ID` `B<feed id>-<NN>` in feed order from `01`: `B1-01` is 다대포해수욕장, `B102-21` is 가야대.
  - `normalize_name` also removes all whitespace, `.` and `·`.
  - `StationRegistry.needs_choice(name: str) -> bool`: true when the stations with this normalized name include a Busan one and lie more than 0.05 degrees apart in latitude or longitude.
  - `_resolve_station` raises HTTP 400 `"{name}은(는) 여러 곳에 있어요. 목록에서 골라 주세요."` when `station_id` is missing or unknown and `needs_choice(name)`.

- [ ] **Step 1: Collect the stations.** Write a throwaway script in a temp directory, not in the repo. It reads each line's station order from the feed (`GET http://localhost:8000/subway/busan?lineId=1|2|3|4|101|102`) and calls `search_routes_with_raw_response` once per line, one at a time, keeping each raw answer. Coordinates are `lon, lat`:

| Line | From | To |
|---|---|---|
| 부산1호선 | 128.9655, 35.0484 | 129.0950, 35.2838 |
| 부산2호선 | 129.1768, 35.1699 | 129.0263, 35.3386 |
| 부산3호선 | 128.9487, 35.1717 (공항, so the route starts at 대저) | 129.1148, 35.1655 |
| 부산4호선 | 129.0683, 35.2050 | 129.1695, 35.2358 |
| 동해선 | 129.0600, 35.1645 | 129.3535, 35.5395 |
| 부산김해경전철 | 128.9885, 35.1623 | 가야대: look its position up; 128.8716, 35.2604 stops one station short |

  Take each stop's name and position from legs whose `route` is that line, matched to feed order through the new `normalize_name`. Stop and report if a line does not come to 40, 43, 17, 14, 23 and 21 stations, or if a neighbouring pair is more than 15 km apart.

- [ ] **Step 2: Save the samples.** `tmap-busan-routes.json`: the raw 부산3호선 answer, which also has a 부산김해경전철 leg. `subway-busan-lines.json`: `{"<lineId>": <feed answer>}` for all six lines.

- [ ] **Step 3: Write the failing tests**

```python
# tests/test_stations.py
REAL = StationRegistry.from_csv(Path("data/stations.csv"))

def test_every_busan_station_is_listed_once_per_line():
    count = Counter(s.line for s in REAL.stations if s.line in BUSAN_LINES)
    assert count == {"부산1호선": 40, "부산2호선": 43, "부산3호선": 17, "부산4호선": 14, "동해선": 23, "부산김해경전철": 21}
    assert len({s.station_id for s in REAL.stations}) == len(REAL.stations)

def test_busan_stations_are_in_busan():
    assert all(34.9 < s.lat < 35.7 and 128.7 < s.lon < 129.5 for s in REAL.stations if s.line in BUSAN_LINES)

@pytest.mark.parametrize(("a", "b"), [
    ("괘법 르네시떼", "괘법르네시떼"), ("경성대.부경대", "경성대·부경대"), ("부산역", "부산"),
])
def test_names_match_across_spaces_and_dots(a, b):
    assert normalize_name(a) == normalize_name(b)

def test_a_line_picks_the_city():
    assert REAL.find("시청", "1호선").lat > 37
    assert REAL.find("시청", "부산1호선").lat < 36

def test_every_feed_station_is_in_the_list():
    feed = json.loads(Path("docs/api-samples/subway-busan-lines.json").read_text())
    keys = {"1": "부산1호선", "2": "부산2호선", "3": "부산3호선", "4": "부산4호선", "101": "동해선", "102": "부산김해경전철"}
    for line_id, answer in feed.items():
        for stop in answer["data"]:
            assert REAL.find(stop["stn"], keys[line_id]).line == keys[line_id]

@pytest.mark.parametrize(("name", "asks"), [
    ("시청", True), ("교대", True), ("좌천", True),            # two cities; two places in Busan
    ("서면", False), ("벡스코", False), ("부산역", False),      # one place, even on two lines
    ("강남", False), ("양평", False),                         # Seoul alone never asks, as before
])
def test_needs_choice(name, asks):
    assert REAL.needs_choice(name) is asks
```

```python
# tests/test_api_routes.py: an app whose registry has 시청 in both cities and 서면
def test_a_typed_name_in_both_cities_asks_the_rider_to_pick(...):   # start, end and via, parametrized
    assert response.status_code == 400
    assert response.json()["detail"] == "시청은(는) 여러 곳에 있어요. 목록에서 골라 주세요."
    # and search_routes_with_raw_response was not called

def test_a_picked_station_is_never_questioned(...):                 # start_id="B1-28"
    assert response.status_code == 200
    # and the Tmap fake received Busan's 시청 coordinates
```

```python
# tests/test_tmap.py: _parse_itineraries on tmap-busan-routes.json
def test_busan_routes_are_parsed_with_line_keys_and_track():
    legs = [leg for it in parsed for leg in it.legs if leg.route == "부산3호선"]
    assert legs and all(leg.line_key == "부산3호선" and len(leg.shape) > len(leg.stations) for leg in legs)
```

- [ ] **Step 4:** Run those three files. Expected: the new tests fail.
- [ ] **Step 5:** Append the rows and implement `normalize_name`, `needs_choice` and the `_resolve_station` check.
- [ ] **Step 6:** Run `uv run pytest -q`. Expected: all pass. Remove the throwaway script.
- [ ] **Step 7:** Commit: `feat: search Busan stations`.

---

### Task 3: End a leg on time, and survive a feed outage

These two changes affect every line.

**Files:**
- Modify: `app/journey.py` (`_tick`, `_realtime_update`, `_track_loop`; new `_fall_back_to_timer`)
- Test: `tests/test_journey.py`

**Interfaces:**
- Produces: `JourneyManager._fall_back_to_timer(self, j: ActiveJourney, now: float) -> None`. Sets timer mode, clears `missing_since`, and moves `leg_started_at` so the timer starts where the train is: `now - max(section_time, 60) * (idx + fraction) / (station count - 1)`. `now` here is the moment the feed lost the train (`missing_since`), or the present while the train has not reached the rider. `idx, fraction` come from `_hop_position(j, now)`; if `idx < j.logged_idx`, use `j.logged_idx, 0.0`. Persists `tracking_mode` and `leg_started_at`.
- `_tick` catches `SubwayApiError` around `_realtime_update` and counts it toward the same 90 seconds (`LOST_TRAIN_FALLBACK_SECONDS`) as a missing train. It keeps apart "no answer" and "answered without the train", because Task 5 needs the difference.
- `_realtime_update` completes the leg whenever `idx` is the last planned stop, whatever the status.

- [ ] **Step 1: Write the failing tests**, using the file's `FakeTime`, `quiet` and `alarm_manager` patterns.

```python
async def test_a_train_leaving_the_last_stop_ends_the_leg(...):
    # locate_train -> LegTrainStatus(leg_index=2, status="departed", station_name="도곡")
    assert j.state != JourneyState.ON_TRAIN

async def test_a_feed_outage_becomes_timed_after_90_seconds(...):
    # locate_train raises SubwayApiError at +0, +5 and +60: still "realtime"; at +91: "timer"

async def test_a_short_outage_keeps_the_live_train(...):
    # raises at +0 and +30, answers at +40, raises at +80 and +100
    assert j.tracking_mode == "realtime"

async def test_timed_tracking_carries_on_from_the_last_logged_stop(quiet, ...):
    # stops 1 and 2 of 5 logged 60 s apart (schedule is 120 s per stop), then a 91 s outage
    assert j.last_status.station_index in (2, 3)
    assert j.state == JourneyState.ON_TRAIN
    _assert_one_way(manager, j)

async def test_an_outage_before_the_train_arrives_times_the_ride_from_now(...):
    # boarded 600 s ago on a 240 s leg; last answer had leg_index None (still before boarding); then a 91 s outage
    assert j.state == JourneyState.ON_TRAIN
    assert j.last_status.station_index == 0

async def test_a_backward_jump_in_the_feed_keeps_one_line(quiet, ...):
    # answers in turn: arrived 1, departed 1, arrived 2, approaching 1, departed 2, arrived at the end
    # (guards existing behaviour, so it may pass before Step 3)
    _assert_one_way(manager, j)

async def test_the_alarm_still_fires_after_an_outage(alarm_manager, ...):
    # exactly one notification for the leg, sent in timer mode
```

- [ ] **Step 2:** Run `uv run pytest tests/test_journey.py -q`. Expected: the new tests fail.
- [ ] **Step 3:** Implement as described in Interfaces.
- [ ] **Step 4:** Run `uv run pytest -q`. Expected: all pass, with `test_missing_train_fallback_is_based_on_elapsed_time` unchanged.
- [ ] **Step 5:** Commit: `fix: end a leg on time and keep tracking through a feed outage`.

---

### Task 4: Busan lines on screen

**Files:**
- Modify: `frontend/lib/line-colors.ts`, `frontend/app/layout.tsx`, `frontend/app/manifest.ts`
- Test: `frontend/lib/line-colors.test.ts`, `frontend/components/station-autocomplete.test.tsx`

**Interfaces:**
- Produces: `LINE_COLORS` entries `부산1호선 #F06A00`, `부산2호선 #81BF48`, `부산3호선 #BB8C00`, `부산4호선 #217DCB`, `동해선 #0066B3`, `부산김해경전철 #8451A0`. The source is Wikipedia's Busan Metro line data: name it in the comment. Before committing, compare with the line map on humetro.busan.kr; if that differs, the official map wins.
- `shortLineLabel`: `부산N호선` gives `N`, `동해선` gives `동해`, `부산김해경전철` gives `김해`.

- [ ] **Step 1: Write the failing tests**

```ts
it("tells Busan's lines from Seoul's", () => {
  expect(getLineColor("부산1호선")).toBe("#F06A00");
  expect(getLineColor("부산1호선")).not.toBe(getLineColor("1호선"));
  expect(["부산1호선", "부산4호선", "동해선", "부산김해경전철"].map(shortLineLabel)).toEqual(["1", "4", "동해", "김해"]);
  expect(["부산1호선", "동해선", "부산김해경전철"].map(lineLabel)).toEqual(["부산1", "동해", "부산김해경전철"]);
});
```

  In `station-autocomplete.test.tsx`: when the search returns 시청 on 1호선 and on 부산1호선, options named `시청 1호선` and `시청 부산1호선` are both shown, and choosing the second passes that station to `onStationSelect`.

- [ ] **Step 2:** Run `npm test`. Expected: the line-color test fails. The autocomplete test may already pass; keep it.
- [ ] **Step 3:** Implement. Both app descriptions become `서울·부산 지하철 이동을 차분하게 안내하는 라이더 여정 서비스`.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck`. Expected: both pass.
- [ ] **Step 5:** Commit: `feat: show Busan lines in their own colors`.

**From here the app can be released alone early.** Lines 1 to 4 are live. The other two offer `탑승` and are timed: with no feed ID yet, their arrivals request fails and the picker falls back to that button.

---

### Task 5: Timetable trains in the tracker

**Files:**
- Modify: `app/lines.py`, `app/subway_feed.py` (`_parse_snapshot`), `app/journey.py` (`_tick`, `snapshot`)
- Test: `tests/test_lines.py`, `tests/test_subway_feed.py`, `tests/test_journey.py`

**Interfaces:**
- Consumes: `TIMETABLE_LINES` (Task 1), the no-answer distinction (Task 3), `docs/api-samples/subway-busan-lines.json` (Task 2).
- Produces:
  - `LINE_KEY_TO_API_ID` gains `"동해선": "busan/101"` and `"부산김해경전철": "busan/102"`.
  - When the answer's `isTimeTable` is true, `_parse_snapshot` moves every entry whose status is `접근` or empty to the previous station in its direction, as `출발`: `dn` from index `i` to `i - 1`, `up` from `i` to `i + 1`. With no previous station it stays, as `도착`. `도착` entries stay unchanged.
  - The leg in `JourneyManager.snapshot()` gains `"timetable": bool` (`line_key in TIMETABLE_LINES`).
  - In `_tick`: the feed answered without the train, the line is in `TIMETABLE_LINES`, and the train was on the leg's last hop (`anchor_phase == "segment"` and `anchor_idx == len(stations) - 2`). Then complete the leg at once.

- [ ] **Step 1: Write the failing tests**

```python
# tests/test_subway_feed.py, stations 가 나 다 with isTimeTable true
@pytest.mark.parametrize("status", ["접근", None])
async def test_a_timetable_train_on_its_way_has_left_the_previous_stop(status):
    # dn train listed at 나 -> 가.dn has it as "출발"; up train listed at 나 -> 다.up has it as "출발"; 나 is empty

async def test_a_timetable_train_with_no_previous_stop_is_standing_there(): ...  # dn at 가, status None -> "도착" at 가
async def test_a_timetable_train_at_a_platform_stays_there(): ...                # "도착" at 나 -> unchanged
async def test_live_answers_are_not_shifted(): ...                              # isTimeTable false, "접근" at 나 -> unchanged

def test_recorded_timetable_answers_lose_no_train(): ...
    # sample lines 101 and 102: same set of train numbers before and after parsing, every status in {"도착", "출발"}
```

```python
# tests/test_journey.py, a 부산김해경전철 leg 공항 → 서부산유통지구 → 괘법르네시떼 → 사상
async def test_a_scheduled_train_that_ends_its_run_at_the_riders_stop_ends_the_leg(...):
    # departed at index 2, then locate_train returns None once
    assert j.state != JourneyState.ON_TRAIN

async def test_an_outage_on_the_last_hop_does_not_end_the_leg(...):
    # departed at index 2, then one SubwayApiError
    assert j.state == JourneyState.ON_TRAIN

async def test_a_scheduled_train_lost_mid_leg_becomes_timed(...):
    # departed at index 0, then None for 91 s
    assert (j.state, j.tracking_mode) == (JourneyState.ON_TRAIN, "timer")

async def test_a_live_train_lost_on_the_last_hop_still_waits_90_seconds(...):   # line_key "부산2호선"

async def test_boarding_a_scheduled_train_that_has_just_left(quiet, ...):
    # onboard candidate at index 0, "departed", then ridden to the end
    _assert_one_way(manager, j)

def test_the_snapshot_says_which_legs_run_on_a_timetable(...):   # True for 부산김해경전철, False for 부산1호선 and 3호선
```

- [ ] **Step 2:** Run the three test files. Expected: the new tests fail.
- [ ] **Step 3:** Implement as described in Interfaces.
- [ ] **Step 4:** Run `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5:** Commit: `feat: follow scheduled trains on 동해선 and 부산김해경전철`.

---

### Task 6: Timetable trains on screen

**Files:**
- Modify: `frontend/lib/types.ts`, `frontend/lib/trains.ts`, `frontend/components/panels/pick-train-panel.tsx`, `frontend/components/panels/ride-panel.tsx`, `frontend/test/fixtures.ts`, `frontend/e2e/fixtures.ts`
- Test: `frontend/lib/trains.test.ts`, `frontend/components/panels/pick-train-panel.test.tsx`, `frontend/components/panels/ride-panel.test.tsx`, `frontend/e2e/rider-flow.spec.ts`

**Interfaces:**
- Consumes: the leg's `timetable` (Task 5).
- Produces:
  - `JourneyLegSnapshot.timetable: boolean`; fixtures default to `false`.
  - `defaultTrain(trains: SelectableTrain[], timetable: boolean): SelectableTrain | null`. On a timetable leg it returns the first train with `ahead === false`, or `null`. Otherwise it behaves as today.
  - Picker, timetable leg with a chosen train: a `panel__note` reading `시간표 기준 · 실제와 다를 수 있어요`, and `열차 없이 탑승` as the first menu item, which calls `boardCurrentJourney(null, false)`.
  - Picker, timetable leg, list loaded, no chosen train: the text `시간표에 곧 올 열차가 없어요.` and the existing `탑승` button.
  - Ride: the same note while `leg.timetable && tracking_mode === "realtime"`. In timer mode the existing note stays.

- [ ] **Step 1: Write the failing tests**

```ts
// trains.test.ts
it("never offers a scheduled train that has already left", () => {
  expect(defaultTrain([gone], true)).toBeNull();
  expect(defaultTrain([gone], false)).toBe(gone);
  expect(defaultTrain([coming, gone], true)).toBe(coming);
});
```

  `pick-train-panel.test.tsx`, on a timetable leg:
  - Only departed trains: `탑승` is the main button, `이 열차 타기` is absent, and `탑승` calls `boardCurrentJourney(null, false)`. The departed trains are still in `scene().trains`; tapping one on the map brings `이 열차 타기`, which boards it as `(trainNo, true)`.
  - A coming train: the note is shown, and `열차 없이 탑승` calls `boardCurrentJourney(null, false)`.
  - A coming train that departs before the next refresh stays chosen.
  - On a live leg there is no note and no `열차 없이 탑승`.

  `ride-panel.test.tsx`: the note shows for a timetable leg in realtime mode; not on a live leg; and in timer mode only the existing estimate note shows.

  `rider-flow.spec.ts`: a two-leg trip from 부산3호선 to 부산김해경전철 shows the note on the second leg only.

- [ ] **Step 2:** Run `npm test`. Expected: the new tests fail.
- [ ] **Step 3:** Implement as described in Interfaces.
- [ ] **Step 4:** Run `npm test` and `npm run typecheck` in parallel, then `npm run build && npm run test:e2e`. Expected: all pass.
- [ ] **Step 5:** Commit: `feat: mark scheduled trains and allow boarding without one`.

---

### Task 7: Documentation and real rides on the dev stack

**Files:**
- Modify: `README.md`, `AGENTS.md`

- [ ] **Step 1: Documentation.** README: the Busan lines, which are live and which run on a timetable, the public-holiday limit, and the end-to-end searches that fill in track before boarding. AGENTS.md: feed IDs with a city, `TIMETABLE_LINES` and the status shift, `needs_choice`, the outage fallback and how it moves `leg_started_at`, the new leg-end rule, and the row for `subway_feed.py` in the data-source table.
- [ ] **Step 2:** Run every check: pytest, Vitest and typecheck in parallel, then build and e2e. Commit: `docs: describe Busan support`.
- [ ] **Step 3: Load the dev stack.** Confirm no journey is active on `http://127.0.0.1:8083/api/journeys/current`, and that the dev app's `REITTI_URL` is the dev Reitti, without printing tokens. If it points at live Reitti, stop and ask. Then back up the dev stack's `data/stations.csv`, copy the new one over it, and run `../../../../subway-tracker-dev/update.sh feat/busan-subway`.
- [ ] **Step 4: Ride one, live with a transfer.** Through the dev API, between 06:00 and 23:00: search 부산진 → 전포 by station ID (부산1호선, then 부산2호선 at 서면), start the journey, board the nearest train on each leg by number, and let both legs end by themselves. Expected: both legs stay `realtime`, and the journey reaches `completed`.
- [ ] **Step 5: Ride two, timetable to a terminus.** Search 공항 → 사상, board a scheduled train, and let it end. Expected: the leg ends within 30 s of the feed dropping the train, at about the scheduled time.
- [ ] **Step 6: Check dev Reitti.** Both trips are on the timeline, following the track with no doubling back. Take a screenshot of each on the map, and of the picker with the 시간표 note, for the rider.
- [ ] **Step 7: Report** what passed, with the screenshots, and ask whether to open a PR and put it on the live app. After a live release, search each of the six lines end to end once, so track before boarding is drawn with its real shape.
