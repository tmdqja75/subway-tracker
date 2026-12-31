# Map-First Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the rider app into one tilted map with panels over it, a 3D train, one-tap saved routes, and a settings page.

**Architecture:** One `MapStage` stays mounted for the life of the page. Each screen is a panel that also describes what the map should show as a plain `MapScene` object, so panels never touch the map library. The server gains saved routes, alarm settings, a full train list, and a few journey fields; ride tracking changes only for express routes.

**Tech Stack:** FastAPI, SQLite, Next.js 16 static export, React 19, MapLibre GL 5.24.2, three.js 0.180.0, Vitest, Playwright.

**Spec:** [`docs/superpowers/specs/2026-12-30-map-redesign-design.md`](../specs/2026-12-30-map-redesign-design.md). Read it with the mockups beside it before starting any task.

## Global Constraints

- Branch `feat/map-redesign`. Never commit to `main`. Do not push or deploy unless the owner asks.
- New runtime dependencies, exact versions: `maplibre-gl` 5.24.2 and `three` 0.180.0. Dev only: `@types/three` 0.180.0. The mockups were proven on these major versions. Remove `leaflet` and `@types/leaflet` in Task 14. No others.
- The rider app stays a static export. `/api` routes stay mounted before static files.
- All visible rider text is Korean, sentence style, no middle dots, no all-caps labels, no decorative headings.
- Colors, light then dark: ink `#14263B`/`#F1F5F8`, secondary `#5A6B7D`/`#A3B2C0`, panel `#FFFFFF`/`#1D2A38`, map ground `#E8EDF0`/`#16212D`, water `#BCD8E6`/`#0D3148`, covered track `#9DB0BF`/`#56687A`.
- Touch targets are at least 44px. Every control works by keyboard and has an accessible name.
- With `prefers-reduced-motion: reduce`, the camera and car jump instead of gliding.
- The map must not redraw when nothing changed, and polling must not rebuild it.
- Panels must work when the map fails. The OpenFreeMap credit stays visible.
- Tests never call a real outside service: Seoul feed, Tmap, Reitti, AeroAPI, OpenFreeMap, font hosts.
- Coordinates in our code are `[lat, lon]`. Only `components/map/engine.ts` converts to MapLibre's `[lon, lat]`.
- Existing success-lock behavior stays: after an action succeeds, its buttons stay disabled until the journey snapshot changes.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

- **Returning to the app after the phone was locked:** the screen refreshes at once instead of showing an old position (Task 14).
- **The chosen train leaves the list between the last refresh and the tap:** a short message, a fresh list, and a working button (Task 10).
- **Long station names on the sign, such as 동대문역사문화공원:** names never overlap on a 390px phone (Task 14).
- **Saved routes fail to load:** the owner can still search and ride (Task 11).
- **A route with no track shape, or an earlier stop with no coordinates:** trains still appear in a sensible place and nothing crashes (Task 7).

## File Structure

| File | Responsibility |
|---|---|
| `app/subway_feed.py` | Feed positions, now matched to planned stops; full train list |
| `app/db.py`, `app/api.py`, `app/models.py` | Saved routes, alarm settings, their endpoints |
| `app/journey.py` | Alarm rule, early-stop flag, merged flag, dismiss |
| `frontend/lib/geometry.ts` | Route geometry math, moved out of the old map component |
| `frontend/lib/ride.ts` | What the sign and the minutes show during a ride |
| `frontend/lib/trains.ts` | Trains you can choose: order, text, position |
| `frontend/lib/labels.ts` | Keeps map labels from overlapping |
| `frontend/lib/map-scene.ts` | The `MapScene` type shared by panels and map |
| `frontend/components/map/` | `map-stage.tsx` (React edge), `engine.ts` (MapLibre), `train-model.ts` (three.js), `palette.ts` |
| `frontend/components/panels/` | `home`, `search`, `pick-train`, `ride`, `finished`, `settings`, each `*-panel.tsx` |
| `frontend/components/ui/` | `station-sign`, `line-diagram`, `line-bar`, `action-menu`, `button` |
| `frontend/hooks/` | `use-display-settings`, `use-hash-view`, existing hooks |
| `frontend/components/journey-app.tsx` | Chooses the panel, owns the map |

Run server tests with `.venv/bin/python -m pytest`. Run frontend commands inside `frontend/`; run `npm ci` once first.

---

### Task 1: Follow express routes correctly

**Files:**
- Modify: `app/subway_feed.py` (`locate_train`, `onboard_candidates_from_snapshot`)
- Test: `tests/test_subway_feed.py`, `tests/test_journey.py`

**Interfaces:**
- Produces: `_leg_offsets(line_key: str, indices: list[int | None], direction: int) -> list[int]`, the station count from boarding to each planned stop; `_to_leg_position(offsets: list[int], hops: int, status: str) -> tuple[int, str] | None`, the planned stop index and status. `LegTrainStatus` and `OnboardTrain` keep their shape.

- [ ] **Step 1: Write the failing feed test**

```python
EXPRESS_LINE = ["A", "b", "c", "D", "e", "f", "G"]  # an express stops at A, D, G


def _train_at(name: str, status: str = "도착") -> list[StationSnapshot]:
    return [
        StationSnapshot(name=n, up=[], dn=[TrainEntry(status=status, kind="급행", dest="G", no="1")] if n == name else [])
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
```

Use the file's `_leg` helper; extend it to accept any number of names if it doesn't.

- [ ] **Step 2: Run** `.venv/bin/python -m pytest tests/test_subway_feed.py -q`. Expected: the `b`, `c`, `D`, `e`, `f`, `G` cases and the onboard test fail.

- [ ] **Step 3: Implement both helpers and use them in both functions.** `offsets[0]` is 0. For a stop whose name isn't in the feed, use the previous offset plus 1, which keeps today's behavior for local routes. `_to_leg_position` picks the last stop whose offset is at most `hops`. On an exact match it keeps `status`; otherwise the status is `"departed"`. It returns `None` when `hops` is past the last offset. When the train is at a skipped station, `station_name` is the planned stop's name.

- [ ] **Step 4: Write the ride test** `test_express_ride_is_tracked_to_its_real_end` in `tests/test_journey.py`. Board train `1` on a leg planned as A, D, G. Patch `subway_feed.fetch_line_snapshot` to move the train through all seven stations and call `manager._realtime_update(j)` for each. Assert `j.state == JourneyState.ON_TRAIN` after `f`, and that it is no longer `ON_TRAIN` after `G`. Stub `_start_push` as neighbouring tests do.

- [ ] **Step 5: Run** `.venv/bin/python -m pytest -q`. Expected: all pass, including every existing local-route test unchanged.

- [ ] **Step 6: Commit** `fix: match express trains to planned stops`

---

### Task 2: Return every available train

**Files:**
- Modify: `app/subway_feed.py` (`arrivals_from_snapshot`, `boarding_context_from_snapshot`), `app/api.py` (`arrivals`), `app/models.py`
- Test: `tests/test_subway_feed.py`, `tests/test_api_routes.py`

**Interfaces:**
- Produces: `arrivals_from_snapshot(snapshot, leg) -> list[ArrivingTrain]`, no `limit`, nearest first. `/api/journeys/current/arrivals` gains `before: list[{"name": str, "lat": float | None, "lon": float | None}]`, farthest to nearest. `context_before` stays until Task 14 so the old screen keeps working.

- [ ] **Step 1: Write failing tests**
  - `test_arrivals_include_every_approaching_train`: five approaching trains at different stations; assert all five, sorted by `stations_away`.
  - `test_loop_line_does_not_list_trains_already_ahead`: on 2호선, one train two stops before boarding and one two stops after it; assert only the first is returned.
  - `test_arrivals_response_includes_coordinates_of_earlier_stops`: assert `before[-1]` is the stop right before boarding with the registry's coordinates; a stop missing from the registry has `lat` and `lon` of `None`; `len(before)` is at least 3 and reaches one stop beyond the farthest approaching train, or stops at the end of the line.
- [ ] **Step 2: Run** `.venv/bin/python -m pytest tests/test_subway_feed.py tests/test_api_routes.py -q`. Expected: the three new tests fail.
- [ ] **Step 3: Implement.** A train counts as approaching only when its distance to the boarding station is no greater than the distance from the boarding station to it; when the second is `None`, it counts. Look coordinates up with `StationRegistry.find(name, line_key)`. `/board` already checks against the same function, so it accepts any listed train.
- [ ] **Step 4: Run** `.venv/bin/python -m pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: list every available train with earlier stop positions`

---

### Task 3: Saved routes on the server

**Files:**
- Modify: `app/db.py`, `app/models.py`, `app/api.py`
- Create: `tests/test_saved_routes.py`

**Interfaces:**
- Produces: table `saved_routes(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, position INTEGER, itinerary_json TEXT, created_at INTEGER)` and `SavedRoute(id: int, name: str, itinerary: Itinerary)`.

| Call | Body | Success | Errors |
|---|---|---|---|
| `GET /api/saved-routes` | | `SavedRoute[]` in order | |
| `POST /api/saved-routes` | `{name, itinerary}` | the new `SavedRoute`, placed last | 422 bad name |
| `PATCH /api/saved-routes/{id}` | `{name}` | the `SavedRoute` | 404, 422 |
| `PUT /api/saved-routes/order` | `{ids: int[]}` | `SavedRoute[]` | 409 if `ids` isn't exactly the saved set |
| `DELETE /api/saved-routes/{id}` | | `{ok: true}` | 404 |

Names are trimmed and must be 1 to 20 characters. Duplicate names are allowed.

- [ ] **Step 1: Write failing tests:** add then list returns the itinerary unchanged; rename; reorder; reorder with a missing or unknown id returns 409 and changes nothing; delete; unknown id returns 404; blank and 21-character names return 422; routes survive reopening `Database`. Also `test_old_saved_route_still_loads`: insert a row whose legs lack `mode`, `shape`, `transfer_walk_shape`, `transfer_walk_time` and whose itinerary lacks `is_reversed`, then list it. And `test_unreadable_row_is_skipped_not_deleted`: a row with `{}` is left out of the list and stays in the table.
- [ ] **Step 2: Run** `.venv/bin/python -m pytest tests/test_saved_routes.py -q`. Expected: all fail.
- [ ] **Step 3: Implement** the table, database methods, models and endpoints. Log a skipped row by id only.
- [ ] **Step 4: Run** `.venv/bin/python -m pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: store saved routes`

---

### Task 4: Alarm settings and timing

**Files:**
- Modify: `app/db.py`, `app/api.py`, `app/models.py`, `app/journey.py`, `app/notifications.py`
- Test: `tests/test_journey.py`, `tests/test_notifications.py`, `tests/test_api_routes.py`

**Interfaces:**
- Produces: `AlarmSettings(stops_before: int = 1, include_transfers: bool = True)` with `stops_before` limited to 1 to 3; `Database.get_alarm_settings()`, `Database.set_alarm_settings(settings)`, stored in `app_meta`; `GET` and `PUT /api/settings/alarm`; `alarm_due(leg: SubwayLeg, status: TrainStatus | None, stops_before: int) -> bool`, replacing `is_one_stop_remaining`; `Database.release_journey_leg_notification(journey_id, leg_idx)`.

- [ ] **Step 1: Write the failing rule test.** Leg with stations 0 to 5, so the destination is 5.

```python
@pytest.mark.parametrize(("kind", "index", "stops", "due"), [
    ("departed", 4, 1, True), ("between", 5, 1, True), ("estimated", 4, 1, True),
    ("arrived", 4, 1, False), ("departed", 3, 1, False), ("between", 4, 1, False),
    ("departed", 2, 3, True), ("arrived", 2, 3, False), ("departed", 1, 3, False),
    ("arrived", 3, 3, True), ("approaching", 3, 3, True),   # the feed skipped the departure
    ("approaching", 5, 1, False), ("arrived", 5, 3, False),  # already there
    ("before_leg", None, 3, False),
])
def test_alarm_due(kind, index, stops, due): ...


def test_alarm_on_a_short_ride_waits_for_the_train_to_leave():
    # two stations and a 3-stop setting
    assert not alarm_due(short_leg, status("arrived", 0), 3)
    assert alarm_due(short_leg, status("departed", 0), 3)
```

Keep the old test's cases for non-subway legs, one-station legs, and a missing status.

- [ ] **Step 2: Write failing behavior tests**
  - With `include_transfers=False`, a two-ride journey claims only the last ride.
  - Changing `stops_before` during a ride applies at the next update, and a ride that already alerted doesn't alert again.
  - After `missed_train()` and boarding again, the new train claims again, and old delivery rows for that leg are gone.
  - `PUT` with `stops_before` of 0 or 4 returns 422; the defaults are 1 and true.
  - The message body is exactly `곧 도곡에서 내려요. 하차를 준비하세요.`
- [ ] **Step 3: Run** `.venv/bin/python -m pytest tests/test_journey.py tests/test_notifications.py tests/test_api_routes.py -q`. Expected: the new tests fail.
- [ ] **Step 4: Implement.** With `n = min(stops_before, destination)` and `trigger = destination - n`: `departed` and `estimated` are due when `trigger <= index < destination`; `between` when `trigger < index <= destination`; `approaching` and `arrived` when `trigger < index < destination`. Read the settings when evaluating a claim. `missed_train()` releases the claim.
- [ ] **Step 5: Run** `.venv/bin/python -m pytest -q`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: choose when the get-off alarm fires`

---

### Task 5: Journey fields and leaving the finished screen

**Files:**
- Modify: `app/db.py` (column `ended_early INTEGER NOT NULL DEFAULT 0` on `journeys`), `app/journey.py`, `app/api.py`
- Test: `tests/test_journey.py`, `tests/test_api_routes.py`

**Interfaces:**
- Produces, in the journey snapshot: `leg.section_time: int`, `trip.legs[].line_key: str | None`, `trip.legs[].section_time: int`, `ended_early: bool`, `merged: bool`. Also `JourneyManager.dismiss()` and `POST /api/journeys/current/dismiss` returning `{ok: true}`, or 409 unless the journey is completed.

- [ ] **Step 1: Write failing tests:** the new fields are present; `stop_and_send()` sets `ended_early`, and it survives a restart in `push_failed`; a normal arrival leaves it false; `merged` turns true only after `commit_to_timeline()` succeeds; `dismiss()` makes the current journey idle while the database row stays `completed`; dismissing in any other state returns 409; an old database gains the column.
- [ ] **Step 2: Run** `.venv/bin/python -m pytest tests/test_journey.py tests/test_api_routes.py -q`. Expected: the new tests fail.
- [ ] **Step 3: Implement.** `merged` lives on `ActiveJourney` only: a restart already drops completed journeys, so nothing needs storing. `dismiss()` clears `manager.active`.
- [ ] **Step 4: Run** `.venv/bin/python -m pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: add journey details and dismiss a finished ride`

---

### Task 6: Frontend foundation

**Files:**
- Modify: `frontend/package.json`, `frontend/package-lock.json`, `frontend/lib/types.ts`, `frontend/lib/api.ts`, `frontend/lib/line-colors.ts`, `frontend/app/layout.tsx`, `frontend/app/manifest.ts`, `frontend/test/fixtures.ts`
- Create: `frontend/app/tokens.css`, `frontend/hooks/use-display-settings.ts`, `frontend/hooks/use-hash-view.ts`, `frontend/public/fonts/` with `LICENSE.md`
- Test: `frontend/lib/api.test.ts`, `frontend/lib/line-colors.test.ts`, `frontend/hooks/use-display-settings.test.tsx`, `frontend/hooks/use-hash-view.test.tsx`

**Interfaces:**
- Produces:

```ts
// types.ts
interface SavedRoute { id: number; name: string; itinerary: Itinerary }
interface AlarmSettings { stops_before: 1 | 2 | 3; include_transfers: boolean }
interface EarlierStop { name: string; lat: number | null; lon: number | null }
type OnTrainJourney = Extract<ActiveJourneySnapshot, { state: "on_train" }>
// CurrentArrivalsResponse gains before: EarlierStop[]; snapshot types gain the Task 5 fields
// api.ts, each taking an optional AbortSignal last
getSavedRoutes(): Promise<SavedRoute[]>
addSavedRoute(name: string, itinerary: Itinerary): Promise<SavedRoute>
renameSavedRoute(id: number, name: string): Promise<SavedRoute>
orderSavedRoutes(ids: number[]): Promise<SavedRoute[]>
deleteSavedRoute(id: number): Promise<OkResponse>
getAlarmSettings(): Promise<AlarmSettings>
putAlarmSettings(settings: AlarmSettings): Promise<AlarmSettings>
dismissCurrentJourney(): Promise<OkResponse>
// line-colors.ts
textOnLine(color: string): "#FFFFFF" | "#14263B"
// use-display-settings.ts
type Theme = "auto" | "light" | "dark"; type MapView = "tilted" | "flat"
useDisplaySettings(): { theme: Theme; mapView: MapView; resolvedTheme: "light" | "dark"; setTheme(t: Theme): void; setMapView(v: MapView): void }
// use-hash-view.ts
type HashView = "search" | "settings" | "add-route" | null
useHashView(): { view: HashView; open(view: Exclude<HashView, null>): void; close(): void }
```

- [ ] **Step 1: Install** with `npm install --save-exact maplibre-gl@5.24.2 three@0.180.0` and `npm install --save-dev --save-exact @types/three@0.180.0`.
- [ ] **Step 2: Write failing tests**
  - `api.test.ts`: method, path and body of each new call.
  - `line-colors.test.ts`: `textOnLine` gives white for `#00A4E3`, `#0052A4`, `#00A84D`, `#EF7C1C` and ink for `#F5A200`, `#77C4A3`, `#B0CE18`.
  - Display settings: defaults are `auto` and `tilted`; choices survive a remount; broken stored text falls back to the defaults; `auto` follows a `matchMedia` change; `document.documentElement.dataset.theme` is the resolved theme.
  - Hash view: `open("settings")` sets `#settings`; the back event closes it; a page loaded with `#settings` starts closed with the hash removed.
- [ ] **Step 3: Run** `npm test`. Expected: the new tests fail.
- [ ] **Step 4: Implement.** `textOnLine` returns white when its contrast ratio with the color is at least 2.7, which keeps the approved white on 4호선 blue. Display settings live in `localStorage` under `display`. A small inline script in `layout.tsx` sets `data-theme` before the first paint; add `suppressHydrationWarning` to `<html>`. Set `viewportFit: "cover"` and theme colors for both schemes. Update the manifest colors to `#E8EDF0` and `#14263B`. Fix fixtures to use real line keys such as `2호선`.
- [ ] **Step 5: Add tokens and fonts.** `tokens.css` defines the Global Constraints colors as `--ink`, `--soft`, `--panel`, `--ground`, `--water`, `--passed`, plus `--fill` (`#EDF1F4`/`#2C3B4A`) and `--hair` (`#DCE3E9`/`#33434F`), for both themes. Get Seoul Namsan medium and bold from the Seoul city government's official font page, and record the source URL and license in `public/fonts/LICENSE.md`. If the license doesn't allow serving it from an app, or no official bold exists, leave out the affected weight and use the fallback fonts. Report which case applied. Font stack: `"Seoul Namsan", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`.
- [ ] **Step 6: Run** `npm test && npm run typecheck && npm run build`. Expected: all pass, and the old screens still work.
- [ ] **Step 7: Commit** `feat: add display settings, API calls and design tokens`

---

### Task 7: Positions, sign and label logic

**Files:**
- Create: `frontend/lib/geometry.ts`, `frontend/lib/ride.ts`, `frontend/lib/trains.ts`, `frontend/lib/labels.ts`, each with a `.test.ts`
- Modify: `frontend/components/maps/live-journey-map.tsx` (import the moved functions)

**Interfaces:**
- Consumes: Task 6 types.
- Produces, all pure:

```ts
// geometry.ts: moved unchanged from live-journey-map.tsx, with their tests
geometryForLiveLeg, positionForLiveTrain, headingForLiveTrain, traveledPathForLiveTrain
pathLength(path: Coordinate[]): number  // metres
// ride.ts
interface Sign { prev: string | null; center: string; next: string | null; centerIndex: number }
rideSign(leg: JourneyLegSnapshot, train: TrainStatus | null): Sign
isWaitingForTrain(journey: OnTrainJourney): boolean
minutesLeft(leg: JourneyLegSnapshot, train: TrainStatus | null): number | null
isEstimated(journey: OnTrainJourney): boolean  // tracking_mode === "timer"
// trains.ts
interface SelectableTrain { trainNo: string; label: string; where: string; ahead: boolean; express: boolean; track: number; position: Coordinate; heading: number }
selectableTrains(leg: JourneyLegSnapshot, arrivals: CurrentArrivalsResponse): SelectableTrain[]
defaultTrain(trains: SelectableTrain[]): SelectableTrain | null
earlierPath(leg: JourneyLegSnapshot, before: EarlierStop[]): Coordinate[]
// labels.ts
interface LabelBox { id: string; x: number; y: number; width: number; height: number; priority: number }
placeLabels(boxes: LabelBox[], gap: number): Record<string, "left" | "right" | "hidden">
```

- [ ] **Step 1: Move the geometry functions and their tests.** Run `npm test`. Expected: pass with no assertion changed.
- [ ] **Step 2: Write failing tests for `ride.ts`**

| Train status at index | Sign centre |
|---|---|
| `arrived` or `approaching` i | stop i |
| `departed` or `estimated` i | stop i+1, never past the last |
| `between` i | stop i |
| `before_leg`, or no train | boarding stop |

  - `prev` is null at the first stop and `next` is null at the last.
  - `isWaitingForTrain` is true in realtime mode while the train is missing, `before_leg`, or `approaching`/`arrived` at index 0. It is false in timer mode, and false when `history_estimated` is true and the train is missing.
  - `minutesLeft`: 1,200 seconds with 25% of the path covered gives 15; it rounds up, is never below 1, and is null without a located train.
- [ ] **Step 3: Write failing tests for `trains.ts`.** `track` is the position in stops from the boarding station: a station's index, minus 0.3 when approaching, plus 0.3 when departed, minus 0.5 for `between`. Earlier stops are negative.
  - Not-yet-left trains come first, nearest first; then trains ahead, nearest first. Drop trains with `matches_direction` false.
  - `where`: `도착` when standing at boarding; `곧 도착` when approaching it; `N정거장 전` for N of 1 or more; the last stop reached plus ` 지남` for trains ahead, or ` 도착` when standing there.
  - `label` is `오이도행`; `오이도행 급행` for express. When two labels and `where` texts are both the same, add ` 4579` (the train number) to each.
  - `defaultTrain` is the first in that order, or null for an empty list.
  - A train between boarding and stop 1 sits on the leg's shape; a train before boarding sits on the straight line between earlier stops.
  - With an empty shape, positions fall back to station coordinates. With a null-coordinate earlier stop, the train sits on the line between the nearest stops that have coordinates. When no earlier stop has any, it sits at boarding.
- [ ] **Step 4: Write failing tests for `labels.ts`:** a lone label goes left; two that collide go left and right; a third that fits nowhere is hidden; the highest priority is never hidden; results don't depend on input order.
- [ ] **Step 5: Run** `npm test`. Expected: the new tests fail. **Implement**, then run again. Expected: all pass. `placeLabels` works through labels by priority, then id, trying left, right, then hidden.
- [ ] **Step 6: Commit** `feat: add ride, train and label logic`

---

### Task 8: The map

**Files:**
- Create: `frontend/lib/map-scene.ts`, `frontend/components/map/map-stage.tsx`, `engine.ts`, `train-model.ts`, `palette.ts`
- Test: `frontend/components/map/map-stage.test.tsx`, `frontend/components/map/engine.test.ts`

**Interfaces:**
- Consumes: `placeLabels`.
- Produces:

```ts
// map-scene.ts
interface MapScene {
  key: string;  // the camera moves to a new view only when this changes
  lines: { id: string; path: Coordinate[]; color: string | "passed" }[];
  stops: { id: string; name: string; position: Coordinate; color: string; size: "small" | "large"; label: boolean }[];
  trains: { id: string; position: Coordinate; heading: number; color: string; label: string | null; selected: boolean; quiet: boolean }[];
  camera: { mode: "fit"; points: Coordinate[] } | { mode: "follow"; trainId: string } | { mode: "city" };
}
// engine.ts
interface MapEngine {
  setScene(scene: MapScene): void;
  setTheme(theme: "light" | "dark"): void;
  setMapView(view: MapView): void;
  setInset(inset: { left: number; bottom: number }): void;  // px covered by panels
  recenter(): void;
  destroy(): void;
}
createMapEngine(container: HTMLElement, options: { theme; mapView; reducedMotion: boolean; onTrainTap(id: string): void; onFollowChange(following: boolean): void; onFail(): void }): MapEngine
// map-stage.tsx
<MapStage scene inset theme mapView onTrainTap />  // also renders the location button when following stopped
```

- [ ] **Step 1: Write failing tests.** Stage, with `./engine` mocked: creates one engine for many scene changes; passes each new scene, theme, view and inset; destroys it on unmount; shows the button 내 열차로 돌아가기 only after `onFollowChange(false)` and calls `recenter`; when the engine import or `onFail` fails, it renders an empty ground-colored area with no alert. Engine, with `maplibre-gl` and `three` mocked: one `Map` for its whole life; an equal scene causes no source update and no repaint; the camera moves on a new `key` and, in follow mode, on train moves; no camera moves after a drag until `recenter`; `destroy` removes the map and disposes three.js objects.
- [ ] **Step 2: Run** `npm test -- components/map`. Expected: fail.
- [ ] **Step 3: Build the engine**
  - Style `https://tiles.openfreemap.org/styles/liberty`. On load, hide every `building`, `rail`, `hatching` and `boundary` layer and all symbol layers except those matching `place` or `water_name`. Recolor per theme:

| Layers | Light | Dark |
|---|---|---|
| `background` | `#E8EDF0` | `#16212D` |
| `water` | `#BCD8E6` | `#0D3148` |
| `park`, `wood`, `grass`, `cemetery` fills | `#D3E4D3` | `#182E2C` |
| `landuse`, `landcover` fills | `#E3E9ED` | `#1A2633` |
| road, bridge, tunnel lines | `#FFFFFF` | `#2C3B4A` |
| their `casing` lines | `#D5DDE3` | `#16212D` |

  - Compact attribution control at the top left. No zoom buttons.
  - Our own labels are HTML markers in the app font, placed by `placeLabels`. A train's label is a button that calls `onTrainTap`; tapping the car does too, with a hit area of at least 44px. Selected trains have the highest priority.
  - Tilted view: pitch 58 when following, 22 when fitting several trains, 35 for a whole route. Flat view: pitch 0 everywhere, north up.
  - Follow: bearing is the train's heading minus 24, zoom 15.75, train slightly below centre of the uncovered area. A `city` camera shows central Seoul, `[37.5665, 126.978]`, zoom 10.5.
  - Trains move from the drawn position to the new one over 4.5 seconds, linearly, and only repaint while moving. With reduced motion they jump.
  - Call `onFail` if WebGL is missing, the style request fails, or setup throws.
- [ ] **Step 4: Build the car.** `createTrainCar(color: string): THREE.Group`, in metres, front facing +y: body 30 wide, 88 long, 34 high with rounded top edges, `#F3F6F8`; side stripes and front band in `color`; seven dark windows per side; two roof units; dark front and rear windows; pale front lights, red rear lights. In follow view draw it at real scale 1. When several trains show, scale it so the car is about 38px long. Mount it as a MapLibre custom layer, `renderingMode: "3d"`, sharing the map's WebGL context. The transform isn't obvious, so use this:

```ts
render(gl, args) {
  const origin = maplibregl.MercatorCoordinate.fromLngLat(originLngLat, 0);
  const s = origin.meterInMercatorCoordinateUnits();
  camera.projectionMatrix = new THREE.Matrix4()
    .fromArray(args.defaultProjectionData.mainMatrix)
    .multiply(new THREE.Matrix4().makeTranslation(origin.x, origin.y, origin.z).scale(new THREE.Vector3(s, -s, s)));
  renderer.resetState();
  renderer.clearDepth(); // the train is always drawn above the ground
  renderer.render(scene, camera);
}
```

  Cars are placed in metres east (x) and north (y) of `originLngLat`, with `rotation.z = -heading` in radians.
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: pass.
- [ ] **Step 6: Look at it.** Add a temporary, uncommitted `frontend/app/map-check/page.tsx` showing a follow scene and a seven-train scene, in both themes and both views. Take phone-size screenshots (390×844) and compare with `ride-closed.jpg`, `ride-dark.jpg` and `trains-map.jpg`. Fix differences, then delete the page.
- [ ] **Step 7: Commit** `feat: add the 3D map`

---

### Task 9: Shared pieces and the ride panel

**Files:**
- Create: `frontend/components/ui/station-sign.tsx`, `line-diagram.tsx`, `line-bar.tsx`, `action-menu.tsx`, `frontend/components/panels/ride-panel.tsx`, `frontend/app/panels.css`
- Test: a `.test.tsx` beside each of `station-sign`, `line-diagram`, `action-menu`, `ride-panel`

**Interfaces:**
- Consumes: `rideSign`, `minutesLeft`, `isWaitingForTrain`, `isEstimated`, `MapScene`, `textOnLine`.
- Produces:

```tsx
<StationSign prev center next color expanded? onToggle? />  // centre is a button with aria-expanded when onToggle is given
<LineDiagram stations={{ name; state: "passed" | "current" | "ahead" }[]} color trains?={SelectableTrain[]} selected? onSelect? />
<LineBar legs={{ line_key; section_time }[]} />  // aria-label lists the lines, e.g. "4호선, 2호선, 수인분당선"
<ActionMenu items={{ label; confirm?: { title; action }; danger?; onSelect }[]} disabled? />
rideScene(journey: OnTrainJourney): MapScene
<RidePanel journey onRefresh onScene={(scene: MapScene) => void} diagramOpen onDiagramToggle />
```

- [ ] **Step 1: Write failing tests**
  - Tapping the centre name opens the stop list and tapping again hides it. The list has only this ride's stops, with passed, current and ahead states.
  - Text below the sign: `동대문역사문화공원에서 환승` before the last ride and `선릉에서 내리기` on it, with `7분` beside it and nothing when the minutes are null.
  - While waiting: `열차를 기다리는 중`, no minutes, no main button, and 내렸어요 inside the menu so getting off is never blocked.
  - Otherwise 내렸어요 is the only main button. Menu: 다른 열차를 탔어요 acts at once; 여기까지 저장하고 끝내기 and 여정 취소 ask first.
  - Estimated rides show `실시간 위치가 없어 시간표로 추정하고 있어요.`
  - None of these appear: train number, point count, last-updated time.
  - A failed action shows its message and unlocks; a successful one stays locked until the snapshot changes. Carry these over from `live-journey.test.tsx`.
  - `rideScene`: covered track uses `"passed"`, the rest the line color; one selected train; every stop of this ride marked and named; follow camera; `key` stays the same across position updates and changes with the ride.
- [ ] **Step 2: Run** `npm test -- components/ui components/panels`. Expected: fail.
- [ ] **Step 3: Implement**, matching `ride-closed.jpg` and `ride-open.jpg`. Reuse the action logic in `live-journey.tsx`. The menu is a native `<dialog>`, which gives focus handling and Escape for free.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: pass.
- [ ] **Step 5: Commit** `feat: add the ride panel`

---

### Task 10: Train selection panel

**Files:**
- Create: `frontend/components/panels/pick-train-panel.tsx` and its test

**Interfaces:**
- Consumes: `selectableTrains`, `defaultTrain`, `earlierPath`, Task 9 pieces.
- Produces: `pickTrainScene(leg, trains, selectedNo, before): MapScene`; `<PickTrainPanel journey onRefresh onScene tappedTrain={{ id: string; at: number } | null} diagramOpen onDiagramToggle />`. `tappedTrain` carries taps from the map.

- [ ] **Step 1: Write failing tests**
  - Every train from the response is in the scene; the nearest one that hasn't left is selected.
  - Tapping a map train or a diagram train selects it, and the diagram then closes. 이 열차 타기 boards it, with `retroactive: true` only for trains ahead.
  - The selection survives a refresh. If that train is gone, the default is selected.
  - The diagram shows the last three earlier stops, more if an approaching train is farther, then this ride's stops, opened at the boarding stop.
  - A 409 when boarding shows `그 열차는 이제 탈 수 없어요. 다른 열차를 골라 주세요.`, refreshes the list at once, and leaves the button usable.
  - Uncovered line: one 탑승 button, `boardCurrentJourney(null, false)`, no train requests. A covered line with an empty list or a failed feed shows the same button; trains return when the feed does.
  - Polls every 15 seconds, and a late older response never replaces a newer one. Carry these over from `train-picker.test.tsx`.
  - 여정 취소 is in the menu and asks first.
  - `pickTrainScene` fits boarding, the selected train, and trains within three stops. Its `key` depends on the ride only, so refreshes don't move the camera.
- [ ] **Step 2: Run** `npm test -- pick-train`. Expected: fail. **Implement**, matching `trains-map.jpg` and `trains-line.jpg`. **Run** `npm test && npm run typecheck`. Expected: pass.
- [ ] **Step 3: Commit** `feat: add the train selection panel`

---

### Task 11: Home and search panels

**Files:**
- Create: `frontend/components/panels/home-panel.tsx`, `search-panel.tsx`, `frontend/components/ui/name-dialog.tsx`, and tests
- Modify: `frontend/components/station-autocomplete.tsx` (class names only)

**Interfaces:**
- Produces: `homeScene(routes: SavedRoute[]): MapScene`; `<HomePanel routes={SavedRoute[] | null} failed onRetry onStarted onSearch />`; `<SearchPanel mode="start" | "save" onStarted onSaved onClose />`; `<NameDialog title initial? onSubmit onClose />` with a 20-character limit.

- [ ] **Step 1: Write failing tests**
  - Home: one tap calls `startJourney` once with the saved itinerary, even on a double tap. Each row reads `출근`, `상계에서 선릉`, and has its line bar.
  - No saved routes: `자주 타는 경로를 저장해 두면 한 번에 시작할 수 있어요.` and the 다른 역으로 가기 button.
  - Loading failed: `저장한 경로를 불러오지 못했어요.`, a 다시 시도 button, and 다른 역으로 가기 still works.
  - Start failed: a message appears and the row works again.
  - `homeScene`: the first route's rides in line colors with labelled ends and unlabelled transfers; the city camera with no routes.
  - Search: start, end, up to three via stations and recent routes work as in `journey-search.test.tsx`. There is no "most used" list, fare, or walking time.
  - A result shows `52분`, `환승 2회` (or `환승 없음`) and the line bar. In `start` mode tapping it starts the ride and 저장 opens the name dialog. In `save` mode tapping it opens the name dialog and never starts a ride.
- [ ] **Step 2: Run** `npm test -- home-panel search-panel`. Expected: fail. **Implement**, matching `home.jpg`; home takes at most half the screen height and scrolls inside. Search is a full-height panel. **Run** `npm test && npm run typecheck`. Expected: pass.
- [ ] **Step 3: Commit** `feat: add home and search panels`

---

### Task 12: Finished panel

**Files:**
- Create: `frontend/components/panels/finished-panel.tsx` and its test

**Interfaces:**
- Produces: `finishedScene(journey, points: TrackPoint[] | null): MapScene`; `<FinishedPanel journey onRefresh onScene onLater />`.

- [ ] **Step 1: Write failing tests**
  - Sending: `기록을 보내는 중` with a progress bar.
  - Done: `선릉 도착`, 타임라인에 합치기 and 완료. After merging, or when `merged` is true, `타임라인에 합쳤어요` replaces the merge button. 완료 calls `dismissCurrentJourney`, then refreshes.
  - `ended_early`: the title is `기록을 저장했어요`, and the scene draws only the recorded points from `getCurrentJourneyPoints`. If that request fails, the map shows no route rather than the full plan.
  - Failed: the server's one-sentence `message`, `기록은 그대로 저장되어 있어요.`, 다시 보내기 and 나중에. The technical `detail` is not shown.
  - Retry and merge fire once per tap and unlock on failure. Carry these over from `transfer-status.test.tsx`.
- [ ] **Step 2: Run** `npm test -- finished-panel`. Expected: fail. **Implement**, matching `finished.jpg` with the second button added. **Run** `npm test && npm run typecheck`. Expected: pass.
- [ ] **Step 3: Commit** `feat: add the finished panel`

---

### Task 13: Settings

**Files:**
- Create: `frontend/components/panels/settings-panel.tsx` and its test

**Interfaces:**
- Consumes: `useNotificationSettings`, `useDisplaySettings`, Task 6 API calls, `NameDialog`, `LineBar`.
- Produces: `<SettingsPanel routes onRoutesChange={(routes: SavedRoute[]) => void} onAddRoute onClose display={ReturnType<typeof useDisplaySettings>} />`.

- [ ] **Step 1: Write failing tests**
  - Groups 저장한 경로, 하차 알림, 화면 with the rows in the spec's table.
  - Tapping a route offers 이름 바꾸기, 위로, 아래로 and 삭제. Moving is disabled at the ends. 삭제 asks first. A failed change restores the old list and shows a message.
  - 몇 정거장 전 and 환승역에서도 받기 save at once and go back to the old value with a message if saving fails.
  - 알림 받기 keeps every behavior in `notification-settings.test.tsx`, with short reasons: `이 브라우저는 알림을 지원하지 않아요.`, `브라우저에서 알림이 차단되어 있어요.`, `서버 알림이 꺼져 있어요.`
  - 테마 and 지도 change the display settings at once.
- [ ] **Step 2: Run** `npm test -- settings-panel`. Expected: fail. **Implement**, matching `settings.jpg`. Choices are native radio groups and switches use `role="switch"`. **Run** `npm test && npm run typecheck`. Expected: pass.
- [ ] **Step 3: Commit** `feat: add the settings page`

---

### Task 14: Switch the app over

**Files:**
- Rewrite: `frontend/components/journey-app.tsx` and its test, `frontend/app/globals.css`, `frontend/e2e/fixtures.ts`, `frontend/e2e/rider-flow.spec.ts`, `frontend/test/e2e/home.spec.ts`
- Modify: `frontend/hooks/use-current-journey.ts` and `frontend/components/panels/pick-train-panel.tsx` with their tests, `app/api.py` (drop `context_before`), `app/subway_feed.py` (drop `boarding_context_from_snapshot` if unused)
- Delete, with their tests: `journey-search`, `route-list`, `journey-stepper`, `live-journey`, `train-picker`, `boarding-line`, `transfer-status`, `notification-settings`, `maps/`, `ui/card`, `ui/status-banner`, `ui/last-updated-label`, `ui/poll-countdown-ring` components, plus `lib/boarding-line.ts` and `lib/train-icon.ts`; the `leaflet` packages

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write failing shell tests** with `MapStage` mocked
  - Snapshot to panel: idle is home; `awaiting_board` is train selection; `on_train` is ride; `pushing`, `completed` and `push_failed` are finished. 나중에 shows home until the snapshot changes.
  - `MapStage` mounts once and stays mounted through every state, and while settings and search are open.
  - The settings button is on every screen, and closing returns to the same screen. Starting or saving a route closes search. 경로 추가 returns to settings.
  - A failed journey load shows a message with 다시 시도, and doesn't show home as if there were no ride.
  - `use-current-journey`: when the page becomes visible again, it refetches at once; hidden pages don't. `PickTrainPanel` does the same for trains.
- [ ] **Step 2: Run** `npm test -- journey-app use-current-journey`. Expected: fail. **Implement** the shell. Pass the measured panel size to the map as `inset`, and add the open diagram's width so it never covers the train. From 900px wide, the panel is a 420px column on the left. Delete the old files and packages.
- [ ] **Step 3: Run** `npm test && npm run typecheck && npm run build`, and in the repo root `.venv/bin/python -m pytest -q` and `git grep -n -i leaflet -- frontend`. Expected: all pass, and no Leaflet left in `frontend`.
- [ ] **Step 4: Rewrite the browser tests.** Serve every `https://tiles.openfreemap.org/**` request from a local style, `{"version":8,"sources":{},"layers":[{"id":"background","type":"background"}]}`, and fail the test on any other outside request. Flows, on desktop and phone:
  1. Saved route, choose a second train on the diagram, board, open and close the stop list, get off, merge, 완료, home.
  2. Search with a via station, save the result, and see it on home.
  3. Settings: change the alarm to 2 stops, switch to dark, go back with the browser's back button, reload, and find both kept.
  4. Failed send, 나중에, home; reload returns to the failed screen; 다시 보내기 succeeds.
  5. Uncovered line boards with 탑승.
  6. With WebGL disabled and with the map style returning 500, flow 1 still works.
  7. At 390px, with 동대문역사문화공원 at the centre and long neighbours, the three sign names' boxes don't overlap, nothing scrolls sideways, and every button is at least 44px.
- [ ] **Step 5: Run** `npm run test:e2e`. It runs desktop and phone at the same time against one server; don't start two copies, since both would use port 4173. Expected: pass with no page errors.
- [ ] **Step 6: Compare** phone-size screenshots of all six screens, light and dark, with the mockups. Fix differences.
- [ ] **Step 7: Commit** `feat: switch the rider app to the map-first design`

---

### Task 15: Documentation and a real ride

**Files:**
- Modify: `README.md`, `AGENTS.md`

- [ ] **Step 1: Update both documents.** `AGENTS.md`: new layout, the `MapScene` boundary, new endpoints and tables, alarm rules, the express matching rule, 완료 and `dismiss`, which old screen exceptions are gone, and the font source. `README.md`: saved routes, settings, map data source. Remove every mention of the old screens and of Leaflet in the rider app.
- [ ] **Step 2: Run everything:** `.venv/bin/python -m pytest -q` and, in `frontend/`, `npm test` and `npm run typecheck` at the same time; then `npm run build`; then `npm run test:e2e`. Expected: all pass.
- [ ] **Step 3: Commit** `docs: describe the map-first app`
- [ ] **Step 4: Ask the owner before deploying to dev.** With approval, run `../subway-tracker-dev/update.sh feat/map-redesign` and check `http://127.0.0.1:8083/`, `/api/saved-routes`, and that `.env` there still points at the dev Reitti. The owner's phone can't reach port 8083, and opening it on the tailnet needs its own approval.
- [ ] **Step 5: The owner takes a real ride** on their phone and checks smoothness, battery, the train's position, and the alarm. Production changes only after that and a merge by the owner.
