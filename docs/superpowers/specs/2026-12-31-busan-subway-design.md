# Busan subway support: design

Status: approved 2026-12-31.

Each point says where it came from: **[you]** the rider decided it, **[call]** proposed here and open to
change, **[found]** checked in the code or against the live services on 2026-12-31.

## Why

The rider wants Busan subway trips logged to Reitti the way Seoul trips
are. **[you]**

## Goals

- Search a Busan route, ride it, and get the trip on the Reitti timeline with the real track shape.
- Lines 1 to 4: pick the actual train and follow its live position. **[you]**
- 동해선 and 부산김해경전철: pick a scheduled train and follow the timetable. **[you]**
- The get-off alarm, transfers, saved routes and recent routes work as they do in Seoul.

## Not in this work

- Other cities. No "city" setting, switch or plug-in structure. **[call]**
- Buses, KTX and ITX, and any Busan line the feed does not have.
- Changes to the subway feed (`~/Documents/server/subway`). Everything here fits in the tracker. **[call]**
- The map's opening view: still Seoul or the first saved route. It moves once a route is chosen. **[call]**

## What would make it a failure

- Seoul tracking behaves differently than before, apart from the two shared changes named in "Tracking".
- A Busan trip mixed with a Seoul one (both have 시청 on a "1호선").
- A timetable position shown as if it were live.

## Approaches considered

| | What | Trade-off |
|---|---|---|
| A. Logging only | Busan stations in search; every line timed from the boarding tap | Smallest, but the log drifts when a train is late |
| B. Live on 1 to 4 | A, plus live trains on lines 1 to 4 | Recommended here; the other two lines stay timed |
| **C. B plus timetable trains** | B, plus scheduled trains to pick on the other two lines | **Picked by the rider.** Most work, and a timetable cannot show a delay |

## What is already true **[found]**

- The feed serves `GET /subway/busan?lineId=` in the same shape as `/subway/seoul`. IDs: `1` to `4`,
  `101` 동해선, `102` 부산김해경전철. The answer's `isTimeTable` is true for the last two.
- Over two polls a minute apart, lines 1 to 4 kept every train number. On all six lines `dn` trains moved
  to higher station indexes and `up` trains to lower ones, which is the tracker's default rule. No loops.
- Tmap names the lines `부산1호선` to `부산4호선`, `동해선` and `부산김해경전철`, all with mode `SUBWAY`, and
  returns every stop with coordinates and a detailed track shape.
- Station names match between Tmap and the feed except for spaces and dots: `괘법 르네시떼`/`괘법르네시떼`,
  `서부산 유통지구`/`서부산유통지구`, `경성대.부경대`/`경성대·부경대`,
  `국제금융센터.부산은행`/`국제금융센터·부산은행`.
- `???` on lines 1 to 4 means Naver last heard "approaching" and now predicts the train has arrived
  (rarely, departed) at that same station. It was about one running train in four.
- The recorded path only moves forward (`logged_idx` in `journey.py`), so Naver's brief backward jumps can
  make the marker flicker but cannot make the logged line double back. No new handling is needed.
- The feed's Busan timetables match its upstream project. 동해선 dates from November 2025,
  부산김해경전철 from April 2024.
- The app's cut-down fonts contain every character in the Busan names checked.

## Design

### Lines and feed

- The line key is Tmap's own name, unchanged: `부산1호선` … `부산4호선`, `동해선`, `부산김해경전철`. This keeps
  the two cities apart in the route cache, history and station lookup. **[call]**
- `lines.py` says for each line key which feed address and ID to use, and whether it is a timetable line.
  `fetch_line_snapshot` requests `/subway/seoul` or `/subway/busan` accordingly.
- `???` is read as `도착`.

### Timetable trains

The feed marks a timetable train `접근` (동해선), or gives it no status (부산김해경전철), at the *next* station
for the entire hop. The tracker treats `접근` as having reached the station. Left alone, each station would
be logged a whole hop early, and the ride would end when the train left the stop before the rider's.

So when an answer has `isTimeTable: true`, convert it while parsing: a train listed at a station as `접근`,
or with no status, becomes `출발` at the station before it in its direction (`dn`: one index lower; `up`: one
higher). If there is no station before it, it becomes `도착` where it is. `도착` entries stay as they are.
Everything after parsing then works on both kinds of line.

### Tracking

- **Leg end, all lines:** a leg completes when its train is at the last planned stop in any state,
  including `departed`. Today `departed` waits one more hop. **[call]**
- **Feed outage, all lines:** if the feed keeps failing for 90 seconds during a ride, switch to timed
  tracking, as already happens for a lost train. Today an outage freezes the train and the get-off alarm
  never fires. Timed tracking must carry on from the last logged station, not restart or skip the leg.
  **[call]**
- **Timetable train that vanishes:** the feed drops a train the second its run ends. If a train on a
  timetable line is missing from a good answer while it was on the leg's last hop, complete the leg
  instead of waiting 90 seconds. A failed request is not "missing".
- The leg-end and outage changes are the only two that Seoul rides share.
- Otherwise a lost train falls back to timed tracking, as today.

### Stations

- Add Busan's stations to `data/stations.csv`, one row per station per line (158 rows: 40, 43, 17, 14, 23,
  21), after the Seoul rows. Use Tmap's names and coordinates, with IDs that cannot clash with Seoul's.
- Build them once from end-to-end Tmap searches. It is a one-off: do not add a generator to the app.
- `normalize_name` also ignores spaces, `.` and `·`. Checked against the Seoul list: four names change and
  none collide.

### Screens

- **Map and rider screens:** the same 3D map and the same screens as Seoul: tilted map, 3D train car in the
  line's color, camera that follows the train, train picker, line diagram, ride and finished panels. Only the
  additions below are new; the map engine needs no change.
- **Track before the boarding stop:** Tmap only describes the ridden stretch, so the app borrows the rest from
  earlier searches (`track_between`) and draws straight lines where there are none. Busan has none yet. Before
  the first ride, search each of the six lines end to end once in the live app to fill it; no code is needed. Those
  searches will show up under recent routes. **[call]**
- **Search:** the same box, with no city switch. Each result already shows its badge and full line name, so
  `시청 · 1호선` and `시청 · 부산1호선` can be told apart, and the picked station decides the city. **[call]**
- **Typed but not picked:** a search sent without tapping a result uses the first station with that name,
  which would always be Seoul's. If the name exists in both cities (at least ten do, such as 시청, 교대 and
  중앙), do not guess: answer with an error asking the rider to pick from the list. The same goes for a name
  Busan uses in two distant places: 좌천 on 1호선 and on 동해선 are about 30 km apart. Other names keep working
  as typed. This applies to start, end and via stops. **[call]**
- **Badges:** short form `1` to `4` in Busan's line colors, `동해`, `김해`; long form `부산1`, `동해`,
  `부산김해경전철`. Take the colors from an official source.
- **Picking a train on a timetable line** shows that it is scheduled: **[call]**

  ```
  사상행                    5정거장 전
  시간표 기준 · 실제와 다를 수 있어요

  [ 이 열차 타기 ]               [ ⋯ ]
                                열차 없이 탑승
                                여정 취소
  ```

  `열차 없이 탑승` boards with timed tracking. It is there because the timetable can be wrong for the day,
  and today a rider who sees any train must choose one. Only timetable lines show it.
- **A scheduled train that has already left is never chosen for the rider.** If none is still to come, which
  is normal at a line's first stop, the main button is `탑승` with timed tracking. Trains that have left can
  still be picked from the map or the line diagram. Without this, a rider waiting at 사상 would be put on
  the train before theirs almost every time. **[call]**
- **During the ride,** `시간표 기준` stays visible while a scheduled train is being followed.
- The app description says 서울 지하철; change it to cover both cities.

## Limits to accept

- On a public holiday the feed uses the weekday timetable for 동해선 and 부산김해경전철. Use `열차 없이 탑승`.
- At a line's first stop (사상, 부전, …) a scheduled train appears only after it departs, so a ride from
  there is timed from the `탑승` tap unless the rider picks the train after it leaves.
- Lines 1 to 4 depend on Naver Map through the feed. If that breaks, rides are timed instead.

## Checking it works

- Unit tests with recorded Busan feed and Tmap answers: line names, the feed address, `???`, the timetable
  conversion in both directions and for both status styles, ending a leg mid-line and at a terminus, name
  matching, 시청 resolving to the picked city, and a typed 시청 asking the rider to pick.
- A feed outage during a ride switches to timed tracking and the alarm still fires. At 사상, the main button
  is `탑승` even when a train has just left.
- A backward jump in the feed leaves the recorded path one-way (`_assert_one_way`).
- All existing backend and frontend tests still pass.
- On `subway-tracker-dev`, ride one live line-1-to-4 trip with a transfer and one 부산김해경전철 or 동해선 trip,
  using real trains, then confirm both on the timeline in `reitti-dev`. Never push test rides to live Reitti.
- Update `README.md` and `AGENTS.md`.

## Constraints

- Work on `feat/busan-subway`, which starts from `main` after the map redesign (PR #19) was merged.
- Work in a separate worktree. The live app reads `data/` from this checkout, so adding Busan stations here
  would show them on the live app before the code supports them.
- `subway-tracker-dev/update.sh` builds from a commit, so dev testing needs local commits, which
  the rider has allowed. The dev stack keeps its own `data/stations.csv`: copy the new one there.
- Putting it on the live app is a separate step that needs the rider's go-ahead after dev testing.
- Tmap is a metered service: tests use recorded answers.

## Left to the builder

Names and shape of the line table, how "timetable" reaches the frontend, station ID format, exact styling
of the 시간표 기준 label.

Order: search, logging and lines 1 to 4 first, in a state that could be released alone, then the timetable
trains. If needed early, all six lines can still be logged. **[call]**
