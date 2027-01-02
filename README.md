# Subway Tracker

Korean subway journey tracker for the Seoul area and Busan. Pick a route, pick your train, and the server
logs your position along the ride (interpolated between stations) and pushes
the trace to your [Reitti](https://www.dedicatedcode.com/projects/reitti/)
instance when you arrive.

Single-user, single process: FastAPI + SQLite + a statically exported Next.js mobile
frontend served from the same app in production.

## Data sources

| Source | Used for |
|---|---|
| Tmap Transit API (`transit/routes`) | route search, per-leg station lists + coordinates, leg travel times |
| Seoul realtime subway position (OA-12764, `realtimePosition`) | tracking the boarded train and showing every train you could take, before and after the boarding station |
| Self-hosted subway feed, `/subway/busan` | the same tracking for Busan: live trains on 1–4호선, timetable trains on 동해선 and 부산김해경전철; no API key needed |
| OpenFreeMap (`tiles.openfreemap.org`, OpenStreetMap data) | the rider map's background, loaded by the browser; no key needed |
| Station master CSV (OA-21232, plus 158 Busan stations) | station-name autocomplete + geocoding search endpoints |
| Reitti `POST /api/v1/ingest/owntracks` | final trace upload (one OwnTracks point per request; deduped by timestamp, so retries are safe) |
| FlightAware AeroAPI `GET /flights/{ident}`, `/flights/{id}/track` | optional flight logging: look up a flight you took and fetch its recorded track (billed per call, about $0.017 per flight) |
| Reitti `POST /api/v1/ingest/overland`, `POST /api/v2/workbench/commit` | flight logging: push a flight track to the `flight` device in one batch, then stitch it into the main timeline |

## Setup

1. **Station CSV**: `data/stations.csv` ships complete: the Seoul-area file from
   [data.seoul.go.kr OA-21232](https://data.seoul.go.kr/dataList/OA-21232/S/1/datasetView.do)
   plus the Busan stations (IDs starting with `B`). If you replace it with a
   newer Seoul file, keep the `B…` rows and the header
   (`역사_ID,역사명,호선,위도,경도`, UTF-8).
2. **Keys**: `cp .env.example .env` and fill in `TMAP_APP_KEY`,
   `SEOUL_API_KEY`, optional fallback `SEOUL_API_KEY_TWO`, `REITTI_URL`,
   `REITTI_TOKEN`.
3. **Run the development servers**:

```bash
# Terminal 1: FastAPI API
uv sync
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000

# Terminal 2: Next.js rider UI (proxies /api requests to FastAPI during development)
cd frontend
npm ci
npm run dev
```

Open `http://127.0.0.1:3000` for the rider UI. In native development, FastAPI
at `http://127.0.0.1:8000` provides `/api/*` and `/debug.html`; use the Next.js
server for the rider UI rather than its root. Only the production Docker image
builds the rider static export and serves it at `/`.
If the shared Grafana LGTM container is running on this machine, copy the
OpenTelemetry variables from `.env.example` to `.env` to export telemetry from
a native run.

### Tests and frontend build

```bash
uv run pytest

cd frontend
npm ci
npm test
npm run typecheck
npm run build
```

Outbound HTTP (Tmap/Seoul/Reitti) is mocked with `respx`; no real network or
keys are needed to run Python tests.

## Production deployment

The production image builds the Next.js static export and serves it from the
same FastAPI process as `/api/*`. This provides a single origin: the rider UI
is at `/`, generated `/_next/...` assets are served by FastAPI, and browser API
requests use the same origin without a separate Next production server.

### Docker Compose (recommended)

Compose keeps runtime data in `./data/`, binds the application to
`127.0.0.1:8081`, and rebuilds the frontend as part of the image build.

```bash
cp .env.example .env
# Edit .env with Tmap, Seoul, and Reitti credentials. Do not commit it.

docker compose config
docker compose up -d --build --remove-orphans
docker compose ps
docker compose logs --tail=100 app
```

Verify the deployed service from the host:

```bash
curl -f http://127.0.0.1:8081/
curl -f http://127.0.0.1:8081/debug.html
curl -f 'http://127.0.0.1:8081/api/stations/search?q=강'
```

The rider UI is at `http://127.0.0.1:8081/` and the retained diagnostic page
is at `http://127.0.0.1:8081/debug.html`. On this deployment, Tailscale Serve
owns the tailnet HTTPS listener on port 8081 and proxies it to this loopback
target; keep the Compose binding on `127.0.0.1` so it does not conflict with
the tailnet listener. Use an HTTPS reverse proxy or Tailscale Serve rather
than exposing the app directly.

The app is opened by its Tailscale name, which ordinary DNS doesn't know. In the
Tailscale admin console under **DNS**, add a global nameserver and turn on
**Override DNS servers**. Without it, an iPhone could stop finding the name after
switching apps: every request then failed without reaching this server.

### App icon and iPhone home screen

The Next.js static export supplies its browser favicon from
`frontend/app/icon.png` and its iPhone Home Screen icon from
`frontend/app/apple-icon.png`. The accompanying `frontend/app/manifest.ts`
declares standalone installation metadata.

To replace the icon everywhere:

1. Replace `frontend/app/icon.png` with the new **square 1024×1024 PNG**. This
   is the favicon and the icon listed in the web manifest.
2. Regenerate the matching 180×180 Apple Touch icon:

   ```bash
   sips -z 180 180 frontend/app/icon.png --out frontend/app/apple-icon.png
   ```

3. Keep the two `icons` entries in `frontend/app/manifest.ts` aligned with the
   files and dimensions above. Update `name`, `short_name`, `description`, or
   the color fields there if the overall product branding has also changed.
4. From `frontend/`, run `npm test`, `npm run typecheck`, and `npm run build`,
   then rebuild and deploy the Docker image.
5. Browsers and iOS cache icons aggressively. Hard-refresh browser tabs; on an
   iPhone, remove the old Home Screen shortcut and use Safari's **Add to Home
   Screen** again after the deployment is reachable over HTTPS.

### Fonts

Signs use Seoul Namsan, whose license does not allow redistribution, so the two
font files are not in git. Add them to a fresh checkout before building the
image, as described in `frontend/public/fonts/LICENSE.md`. Without them the app
uses the phone's own Korean font.

### iPhone destination notifications

**설정 → 알림 받기** turns on alerts for this phone and is the only place that
asks for permission. Below it, choose how many stops before getting off the
alert fires (1 to 3) and whether transfers alert too; these two apply to every
device. Web Push needs HTTPS, a Safari Home Screen-installed app, and
iOS/iPadOS 16.4+. Tapping an alert focuses or opens the app; it does not set an
app-icon badge.

Enable the control separately on every device or browser installation. Its
state reflects that device's subscription, not other devices. Opening the app
re-registers an existing local subscription with the server, without requesting
permission again. If its subscription is missing or uses an older VAPID key,
turn the control on again. Each registered device receives eligible alerts.

Set all three VAPID values in `.env` to enable delivery. Generate and rotate a
new pair together with `uv run vapid --gen --json`; never commit the private
key or log Push subscription endpoints/encryption keys. Permit outbound HTTPS
to Apple Web Push hosts such as `*.push.apple.com`.

```dotenv
WEB_PUSH_VAPID_PUBLIC_KEY=
WEB_PUSH_VAPID_PRIVATE_KEY=
WEB_PUSH_VAPID_SUBJECT=mailto:you@example.com
```

The tracker sends at most one alert per subway leg, when the train leaves the
stop you chose (one stop before by default). On a leg shorter than that, it
fires as the train leaves the first station. Choosing **다른 열차를 탔어요**
re-arms the alert. Bus, train, and ferry legs are excluded. Without live
positions the timetable decides the moment. Push acceptance is an attempt, not
proof iOS displayed an alert.

Keep `./data`, the VAPID key pair, and the exact HTTPS origin (including port)
stable across redeployments. A new origin or lost browser data requires setup
again on the affected device. After key rotation, each device must open the app
and re-enable notifications; other devices' subscriptions are not removed.
Re-registration happens when the app is opened, not while it remains closed.

For manual HTTPS iPhone acceptance: install/open the app from Home Screen, tap
**설정 → 알림 받기** and grant permission, test realtime/timer/transfer legs for exactly
one `곧 [station-name]에서 내려요. 하차를 준비하세요.` alert each, confirm
non-subway legs do not alert, then tap an alert to focus the journey. Record
only pass/fail and non-secret diagnostics.

To deploy an update, pull the intended revision and rebuild the service. The
`./data` bind mount preserves the station CSV and SQLite database.

```bash
git pull --ff-only
docker compose config
docker compose up -d --build --remove-orphans
docker compose ps
```

Back up `data/tracker.db` before major upgrades. Do not use `docker compose
down -v` unless intentionally discarding persistent Docker volumes.

### Direct Docker run

For a one-container deployment, mount `data/` explicitly so the database
survives container replacement:

```bash
docker build -t subway-tracker:next-ui .
docker run --rm -p 8000:8000 --env-file .env \
  -v "$PWD/data:/app/data" \
  -e DB_PATH=/app/data/tracker.db -e STATIONS_CSV=/app/data/stations.csv \
  subway-tracker:next-ui
```

Use a process manager or `--restart unless-stopped` instead of `--rm` for a
long-lived direct deployment.

## Debug view

`http://<server>:8000/debug.html` (or `http://localhost:8081/debug.html` when
using Compose) lists recent journeys with route geometry, logged points on a
horizontal timeline — useful for checking interpolation/
logging behavior without re-riding a train. Every terminal `push_failed` or
`cancelled` journey enables **"Reitti로 데이터 다시 보내기"**, including a
zero-point record. The button previews the selected journey and point count,
then requires a confirmation before calling
`POST /api/debug/journeys/{journey_id}/retry-push`.
That flow first records `pushing` and durable transfer progress in SQLite, then
resends the retained points to Reitti. It never resumes the cancelled tracker.

## Docker + shared Grafana LGTM

The Compose project runs only the tracker. It exports FastAPI request traces,
HTTP metrics, and application logs directly to the already-running shared
Grafana LGTM stack over OTLP/HTTP; it does not start separate Loki, Promtail,
or Grafana containers.

1. Copy `.env.example` to `.env` and fill in the API keys as described above.
2. Start and verify the stack using [Docker Compose (recommended)](#docker-compose-recommended).

The Docker default for `OTEL_EXPORTER_OTLP_ENDPOINT` is
`http://host.docker.internal:4318`, which reaches the host's shared LGTM
container from Docker Desktop. Override it only when LGTM runs elsewhere.

| Service | URL | Purpose |
|---|---|---|
| `app` | http://localhost:8081 | FastAPI app + static frontend |
| shared Grafana | http://localhost:3000 | Explore/query the tracker telemetry |

In Grafana, open **Explore**, select the `Loki` datasource, and query the
application logs with:

```logql
{service_name="subway-tracker"}
```

Traces use the `subway-tracker` service name in Tempo, and FastAPI emits HTTP
request metrics to the shared Prometheus instance. Runtime data is
bind-mounted from `./data` to `/app/data`, so the SQLite DB and station CSV
persist outside the container.

## Using the app

- The map fills the screen and stays in place; a small panel below it changes
  with the trip. The background loads from OpenFreeMap. If it can't load, the
  panels still work.
- **Saved routes** (**저장한 경로**) are listed on the first screen. One tap
  starts the trip. Save one from the search results, and rename, reorder, or
  delete them in **설정**.
- **다른 역으로 가기** searches any other pair of stations, with up to three
  **경유역** (via stations) and your recent routes.
  Each result lists its lines with the boarding station and minutes for each.
- Some names exist in both cities (시청, 교대). Pick the station from the list;
  its line tells you which city. If you only type such a name, the app asks you
  to choose.
- Before boarding, the map shows every train you could take where it is now,
  including ones that just left. Tap a train, or the station name for a list.
  Your own station pulses on both.
- After **이 열차 타기**, the map keeps showing where that train is. It frames the
  train and your station, closes in at each stop, and follows the train once it
  arrives. If you move the map, it stays put until you tap the arrow button.
- While riding, one train car marks your position. Tap the station name in the
  middle of the sign to show or hide all the stops.
- **설정** also has the alarm, light or dark theme, and tilted or flat map. The
  theme and map view are kept per browser.

## How tracking works

- You normally pick a train from the arrivals list at your boarding station.
  If you already boarded before opening the tracker, you can instead choose a
  correctly directed train whose live position is between the leg origin and
  destination. The server then polls the Seoul position API for that train
  number and interpolates lat/lon between station coordinates by elapsed time
  (interpolated points are marked lower-accuracy for Reitti).
- The train list keeps the feed's station-relative state: an arrived train sits
  on its station, an approaching one just before it, a departed one just after.
  The map places a boarded train the same way until it leaves your station, so
  its place between stops is an estimate. Nothing is recorded from that part.
- The line on the map is Tmap's real track. Tmap describes only the stretch you
  ride, so the track before your boarding station comes from routes you searched
  or rode earlier. Where no saved route passes, that part is drawn straight.
- Reitti receives the same track. Points are one per second, so when a hop has
  more track points than seconds, the ones on straight stretches are left out
  first and bends are kept.
- The Seoul position feed provides only a current station-relative observation,
  not a historic departure/stop timeline. While a leg waits at the platform,
  the server polls the line every 15 s (for up to an hour, app open or not)
  and keeps those snapshots in memory. For a train selected after the origin,
  the tracker places its arrival and departure at each station it already
  passed between the two snapshots where its status changed (about ±8 s).
  Anything the snapshots don't cover — e.g. recording started after the train
  left, or the server restarted — falls back to the leg's scheduled time,
  including estimated station pauses. All backfilled points are marked as
  estimated; tracking after the live observation continues normally.
- Realtime tracking uses adaptive polling: `POLL_INTERVAL_SECONDS` is the fast
  cadence near station events (default 5 s), while cruising between stations
  slows to about 30 s. The server starts polling fast again during the next
  station's expected arrival window: 40% of the estimated station-to-station
  time, capped between 15 s and 60 s. Missing trains are retried every 10 s, and
  the server falls back to timer mode only after the train has been absent for
  90 s.
- Arrival at the leg's last station auto-advances to the next leg's train
  picker (transfer) or finishes the journey and pushes to Reitti.
- Manual overrides while riding: **내렸어요** (got off), **다른 열차를 탔어요**
  (back to the train list), **여기까지 저장하고 끝내기** (stop here and send what
  was recorded), **여정 취소** (cancel).
- If you press **내렸어요** late and the next train is already moving, the end of
  the previous ride, the walk, and the new ride share that time, so the
  recorded line never doubles back.
- **Busan**: 부산 1–4호선 use live positions, like Seoul. 동해선 and
  부산김해경전철 publish none, so their trains come from the timetable. You pick
  one the same way, marked **시간표 기준 · 실제와 다를 수 있어요**, and the ride
  is recorded at scheduled times. If none matches your train, use **열차 없이
  탑승** in the menu. The feed doesn't know public holidays, so on a weekday holiday those
  two lines may show the wrong timetable.
- To see real track before your boarding station on a new line, search that line
  end to end once. For Busan that is six searches.
- If the feed itself stops answering during a ride, the ride also continues on
  estimated time after 90 s, from the train's last known position.
- Lines the realtime API doesn't cover (and trains that vanish from the feed)
  fall back to time-based estimation using Tmap's leg travel time.
- Journey state lives in SQLite; the server resumes tracking after a restart,
  and the frontend resumes whatever state the server reports on reload.
- The search screen lists up to five distinct recent routes, newest first, from
  both searches and rides. Selecting one fills in both stations with their lines.
- Route search takes up to three optional **경유역** (via stations) via
  **경유역 추가**. Tmap has no waypoint support, so each hop is searched
  (and cached) separately and the fastest 10 distinct combinations are shown.
  Bus itineraries are filtered out before joining, as in normal search.
  Joined routes show no fare, since Korean fares depend on total distance.
- When a trip has been sent, **완료** returns to the first screen; the trip stays
  in the debug history. **타임라인에 합치기** adds it to the main Reitti timeline
  and is never automatic.
- If sending fails, **다시 보내기** retries. **나중에** hides the failure and shows
  the first screen without changing anything on the server; reload to see it
  again. Starting another trip cancels the failed one.

## Flight logging (optional)

Logs the path of a flight you took into Reitti, replacing the phone's points
between takeoff and touchdown. The phone's taxi and gate points stay.

Setup:

1. In Reitti, create a device named `flight` (Settings → Devices) and copy its
   API token and device id.
2. Set `AEROAPI_KEY` (FlightAware AeroAPI, Personal tier), `REITTI_FLIGHT_TOKEN`,
   `REITTI_FLIGHT_DEVICE_ID` and, if your phone is not device 1,
   `REITTI_DEFAULT_DEVICE_ID`. Until the first three are set, `/api/flights*`
   returns 503.
3. Make an iOS Shortcut (one menu is enough) that calls these endpoints over the
   tailnet and shows the reply's `message`:

| Step | Request | Result |
|---|---|---|
| Log | `POST /api/flights {"number": "KE17", "date": "2026-12-14", "time": "14:30"}` (`time` optional; origin-local) | `review`, or `needs_choice` with `candidates` |
| Choose | `POST /api/flights/{id}/choose {"fa_flight_id": "..."}` | `review` |
| Send | `POST /api/flights/{id}/push` | `pushed`: points are on the `flight` device; check them in Reitti's Workbench |
| Commit | `POST /api/flights/{id}/commit` (60 s or more after Send) | `committed`: stitched into the main timeline |
| Undo | `POST /api/flights/{id}/undo` | back to `pushed`; the phone's points return |
| Delete | `DELETE /api/flights/{id}` (only before Send) | record removed |
| Map | `GET /api/flights/{id}/map` (Shortcut: **Show Web Page**) | map of the stored track: blue where there are fixes, dashed red where there are none |

Errors come back as `{"detail": {"reason", "message"}}`.

Limits:

- Enter the flight after landing and within 9 days. AeroAPI Personal only
  reaches 10 days back; for older flights, Flightradar24 is the manual fallback.
- At most 4 paid AeroAPI calls per flight; normal use is 2. Nothing calls
  AeroAPI automatically.
- Ocean stretches without coverage stay empty; nothing is interpolated.
- Reitti cannot delete pushed points or a device that has received points.
  Undo hides a flight; it does not remove it. Once pushed, a flight's record
  can't be deleted here either.
- Cancelled flights are refused. Diverted flights are logged as flown.

## Notes / limitations

- One journey at a time (single-user by design).
- Interpolation is straight-line between adjacent stations; curves are cut.
- Express trains skip stations; interpolation still anchors on the realtime
  feed, so positions stay roughly correct, but per-segment timing is off.
- The realtime position feed identifies trains by `trainNo`; numbers can
  change at line boundaries (through-running trains) — tracking then falls
  back to timer mode.

## For coding agents

See [AGENTS.md](AGENTS.md) for architecture, the journey state machine, and
known gotchas before making changes.
