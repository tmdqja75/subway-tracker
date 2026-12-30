# Map-first redesign of the rider app

**Date:** 2026-12-30
**Status:** Approved by the owner on 2026-12-30, including the express route fix
**Branch:** `feat/map-redesign`

Points marked **(my call)** were not discussed with the owner. They are proposals, open to change.

## Why

The app has one user, who built it to track their own subway rides. Today's screen explains itself to strangers: a header, a step indicator, banners, and slogans surround a 220px map. The owner wants it modern, uncluttered, easier to use, and centred on the map.

Usage backs this up. Of 413 logged journeys, 214 are the commute between 상계 and 선릉, and 208 of those use the same line combination. Every one still needs a search and a route choice.

## Goals

- The map fills the screen, and everything else sits in a panel over it.
- A 3D subway car shows where the train is on a map you can tilt and rotate.
- A saved route starts with one tap.
- A settings page holds saved routes, get-off alarm timing, and display style.
- Only text that helps at that moment stays on screen.

## Non-goals

- Changing how a ridden train is followed, apart from the express route fix below, how points are recorded, or how rides are sent to Reitti.
- Merging rides into the main timeline automatically. The owner chose to keep the button.
- An alarm-clock style alert or an in-app sound. The owner chose a normal notification.
- 3D buildings, a full-length train, or more than one active journey.
- The debug page and flight logging.
- Knowing which stops an express skips when it is boarded on a route planned for local trains. The feed doesn't say, so the sign can name a stop the train passes. Its position is still correct.

## What would make this a failure

- The map stutters or drains the phone enough that the owner stops opening it.
- A map problem blocks choosing a train, getting off, or recording a ride.
- Explanatory text creeps back in.

## Approaches

| Approach | Trade-off |
|---|---|
| **One map behind everything (chosen)** | The map loads once, and each screen is a panel over it. The camera glides between screens and there is one map to maintain. It is a bigger rewrite of the main screen and its tests. |
| Swap screen by screen | Smaller steps, but the map reloads at each stage of a ride and the old layout stays underneath. |
| A second copy beside the old app | Rejected. The dev deployment on port 8083 already allows trying the new version while production runs. |

The owner chose the first because the map is the point of the redesign.

For the 3D train, the owner chose a real 3D map over a flat map with pre-rendered train pictures. Leaflet can't tilt or show 3D models, so the rider app moves to MapLibre GL for the map and three.js for the train. Leaflet leaves the rider app; the debug page keeps its own copy.

## Look

Mockups are in [`2026-12-30-map-redesign/`](2026-12-30-map-redesign/). They set the layout and mood; they are not pixel specs. They were rendered on a real map with the owner's commute.

The idea is a Seoul platform sign. A band in the line's color runs across the panel, with the next stop in a rounded plate at its centre and the neighbouring stops on either side. This is the one bold element, so everything around it stays plain.

| Token | Light | Dark |
|---|---|---|
| Ink, main button | `#14263B` | `#F1F5F8` |
| Secondary text | `#5A6B7D` | `#A3B2C0` |
| Panel | `#FFFFFF` | `#1D2A38` |
| Map ground | `#E8EDF0` | `#16212D` |
| Water | `#BCD8E6` | `#0D3148` |
| Track already covered | `#9DB0BF` | `#56687A` |

- Line colors come from the existing `getLineColor`. Text on the band must stay readable on light line colors, so it switches between white and ink.
- The typeface is Seoul Namsan, the style used on Seoul's station signs, with the current system fonts as fallback. It is served from the app, not a font CDN. Only the medium weight was found while making the mockups, so the builder must find an official bold file and confirm the license. If that fails, use the fallback fonts.
- Panel and buttons use Korean only. "Most Used Route", "YOUR JOURNEY" and similar labels go.

## Screens

The current journey from the server decides which screen shows. 완료 and 나중에 return to home, and the server remembers 완료 so a reload doesn't bring the finished screen back **(my call)**. Today only the open page remembers it.

### Home: no active journey ([mockup](2026-12-30-map-redesign/home.jpg))

- The map shows the first saved route, or central Seoul when there is none **(my call)**.
- The panel lists saved routes. Each has its name, start and end stations, and a bar of line colors sized by ride time.
- One tap starts the journey with the saved line combination and goes to train choice. A second tap while it starts does nothing. A mistaken start is undone with 여정 취소.
- 다른 역으로 가기 opens search.
- With no saved routes, the panel shows only the search button and one line inviting the owner to save a route.
- A long list scrolls inside the panel, which never covers more than half the screen **(my call)**.

### Search

- It keeps today's functions: start, end, up to three via stations, and station suggestions.
- Recent routes appear underneath. The "most used" list goes, since saved routes replace it.
- Each result shows total time, number of transfers, and the line-color bar. Fare and walking time go **(my call)**.
- Tapping a result starts the journey. A separate save button on the result asks for a name and saves it.

### Choose your train ([map](2026-12-30-map-redesign/trains-map.jpg), [diagram](2026-12-30-map-redesign/trains-line.jpg))

**Map**

- Every train you could take is a 3D car at its current position: trains on their way to the boarding station, and trains already between it and the stop where you get off. The second group is for when you boarded before opening the app.
- Today's limit of three approaching trains goes.
- Each car carries a label with its destination. Labels must not cover each other, unlike in the mockup. When there isn't room, the selected train's label wins.
- The map opens showing the boarding station and the trains near it. Zooming out shows the rest **(my call)**.
- The app has exact track only from the boarding station onward. Before it, the line is drawn straight from stop to stop, so the server must send those stops' coordinates.

**Panel**

- The sign shows the boarding station at its centre.
- Below it is the selected train: its destination and where it is, as 도착, 곧 도착, N정거장 전, or the stop it last reached.
- The nearest train that hasn't left yet is selected at first. If there is none, the nearest one ahead is. Tapping another car selects it. A selection survives refreshes; if that train disappears, the nearest one is selected again and its name changes on screen **(my call)**.
- 이 열차 타기 boards the selected train. It is the only main button, so a mistaken tap on a small car never starts a ride.
- Tapping the station name opens the line diagram, and tapping it again hides it. It shows every train between its stops and scrolls when the line is long. Tapping a train there selects it and closes the diagram **(my call)**. The diagram is also how keyboard and screen reader users choose a train.

**Rules**

- Express trains are marked 급행. The train number appears only when two trains would otherwise look the same.
- The feed has no arrival times, so the screen never shows minutes.
- Positions refresh by themselves every 15 seconds, as now. The countdown ring and refresh button go **(my call)**.
- On a line without live data, the panel shows a single 탑승 button and no trains. The same button appears on a live line when the feed fails or lists no trains, so an outage never blocks recording a ride **(my call)**. That ride is followed by schedule.
- The "…" menu holds 여정 취소, which asks for confirmation.
- After a transfer, the same screen appears for the next line.

### Ride ([closed](2026-12-30-map-redesign/ride-closed.jpg), [open](2026-12-30-map-redesign/ride-open.jpg), [dark](2026-12-30-map-redesign/ride-dark.jpg))

**Map**

- One 3D car sits on the track, with its stripe in the line color. It is drawn far larger than life so it can be seen.
- Track ahead is in the line color, and track behind is grey. Stops on this train's route are marked and named.
- The camera follows the train from behind and above. Dragging the map stops the following, and the location button resumes it.
- The car glides between position updates instead of jumping. The server's coordinates run in a straight line between stations, so the app keeps today's step of placing that progress on the real track. The car never runs ahead of the server.

**Waiting for the chosen train (my call)**

- You can choose a train that is still a few stops away. Until it reaches the platform, the sign shows the boarding station, and the car waits there.
- The line below reads "열차를 기다리는 중", with no minutes. The "…" menu works as usual, and 내렸어요 appears once the train leaves.

**Panel**

- The sign's centre shows the next stop, or the current stop while the train stands there. The stops before and after sit on either side.
- Tapping the centre name opens the stop list, and tapping it again hides it. The list covers the train being ridden, not later transfers, and shows passed, next, and remaining stops. The map shifts so the list doesn't cover the train.
- Below the sign: where to transfer or get off, and the minutes left to that stop.
- The minutes are an estimate: this train's scheduled ride time multiplied by the share of the route still ahead **(my call)**. The current-journey response needs the scheduled time added.
- 내렸어요 is the only main button.
- The "…" menu holds 다른 열차를 탔어요, 여기까지 저장하고 끝내기, and 여정 취소. The last two ask for confirmation.
- When the position comes from the schedule instead of live data, one short line says so. This covers lines without live data and rides where the train drops out of the feed.
- Train number, tracking mode, last-updated time, and saved-point count go.

### Finished ([mockup](2026-12-30-map-redesign/finished.jpg))

- The map shows the whole route.
- While points are being sent, the panel shows progress.
- When done, it shows "선릉 도착" with two buttons: 타임라인에 합치기 and 완료. The mockup was made before the merge decision and shows only 완료.
- After a merge, the merge button is replaced by "타임라인에 합쳤어요". 완료 returns to home.
- After 여기까지 저장하고 끝내기, the title is "기록을 저장했어요" instead of an arrival, and the map shows only the recorded path **(my call)**.
- The server remembers that a ride was merged, so the button doesn't return after a reload **(my call)**.
- If sending fails, the panel gives the reason in one sentence, says the ride is still saved, and offers 다시 보내기 and 나중에. Starting another ride after 나중에 still cancels the failed one, as today.

### Settings ([mockup](2026-12-30-map-redesign/settings.jpg))

It opens from the button at the top right of every screen and covers the map without unloading it. The phone's back gesture closes it **(my call)**.

| Group | Setting | Default | Kept |
|---|---|---|---|
| 저장한 경로 | Add, rename, reorder, delete | Empty | Server |
| 하차 알림 | 알림 받기 | Off until allowed | Each device |
| | 몇 정거장 전: 1, 2, 3 | 1 | Server |
| | 환승역에서도 받기 | On | Server |
| 화면 | 테마: 자동, 밝게, 어둡게 | 자동 | Each device |
| | 지도: 기울여 보기, 위에서 | 기울여 보기 | Each device |

- The defaults match how alerts work today.
- 경로 추가 opens search. Choosing a result there asks for a name and saves it, and does not start a journey.
- Deleting a saved route asks for confirmation.
- 자동 follows the phone's light or dark setting, including the map colors. The right theme is in place from the first paint.
- If alerts are blocked or unsupported, that row says why in a few words.

## Server changes

**Saved routes.** A new table holds the name, order, and complete itinerary of each saved route, with endpoints to list, add, rename, reorder, and delete. Starting one uses the existing `POST /api/journeys`. Saved itineraries are the owner's data, unlike the search cache: later changes to the itinerary model must keep old ones readable.

**Train list.** It returns every approaching train instead of three, and the coordinates of the stops before the boarding station.

**Journey response.** It gains this ride's scheduled time, the line of each part of the trip for the multicolor map, whether the ride ended early, and whether it was merged or dismissed.

**Express route fix.** A route planned as 급행 lists only the stops the train makes, but the feed counts every station on the line. The app uses that count as a position in the shorter list, so it places the train too far ahead and can end the ride early. The position must be matched to the planned stops instead. While the train is at a skipped station, it counts as between the planned stops on either side. This applies to following a ridden train and to the trains offered on the train selection screen.

**Alarm settings.** The stop count and the transfer choice are stored in SQLite, with endpoints to read and change them. A change applies to the ride in progress.

**When the alarm fires:**

- It fires once per train, when the train leaves the station N stops before the destination. With N = 1 this is today's behavior.
- If the feed skips that moment, it fires at the next update that shows the train past it. It never fires once the ride is complete, and the server already treats 접근 at the destination as complete.
- If the ride has N stops or fewer, it fires when the train leaves the boarding station, not when the train is chosen.
- After 다른 열차를 탔어요, the new train can alert again **(my call)**. Today it can't.
- With transfers off, only the last ride of the journey alerts.
- A ride that has already alerted does not alert again when the setting changes.
- The message becomes "곧 {역}에서 내려요. 하차를 준비하세요." It has no stop count, so it is still right if delivery is retried after a restart **(my call)**.

## Constraints

- The rider app stays a static export served by FastAPI. The server stays the only source of truth for a journey.
- Map data comes from OpenFreeMap, a free public service that needs no account. Its credit must stay visible on the map; the mockups leave it out.
- If the map, its data, or 3D graphics fail, the panels keep working over a plain background.
- Polling must not rebuild the map. When nothing moves, the map should not redraw, to save battery.
- With the phone's reduced-motion setting on, the camera and car jump instead of gliding.
- Every control works by keyboard and screen reader, and touch targets are at least 44px.
- The design is for a phone. On a wide screen, the panel becomes a column on the left **(my call)**.

## Checking it works

- Server tests cover saved routes, every alarm rule above, and an express route with skipped stations from start to finish.
- Frontend tests cover each screen and the main flows, with the map replaced by a stand-in since test browsers may lack 3D graphics. Existing tests for removed text and layout are rewritten.
- Browser tests keep map data local and never call OpenFreeMap.
- Before merging, the new version runs on the dev deployment on port 8083, and the owner tries a real ride on their phone. This is the only real check of smoothness and battery use. That port is only reachable from the server itself today, so giving the phone access is a setup step that needs the owner's approval.
- `README.md` and `AGENTS.md` are updated with the new structure.

## Left to the builder

- File and component structure, endpoint shapes, and the order of the work.
- Camera angles, zoom levels, animation timing, and the car's exact model and size.
- How the 3D car is built: in code, as in the mockup, or from a model file.
- Exact wording of short messages, within the tone above.
