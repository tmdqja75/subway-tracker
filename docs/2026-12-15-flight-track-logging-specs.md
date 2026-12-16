# Flight Track Logging

*   **Author:** Seungbeom Ha
*   **Status:** Proposed
*   **Date:** 2026-12-15

--------------------------------------------------------------------------------

## Overview

subway-tracker is a single-user, self-hosted FastAPI app. It records subway rides and sends them to the author's Reitti location-history server. This design adds a second, separate feature: logging the path of a flight the author has taken.

After landing, the author runs an iOS Shortcut and enters the flight number, the departure date and, optionally, the departure time. The app looks the flight up in FlightAware AeroAPI, downloads the positions the plane actually reported, and saves the raw response. When the author confirms it is the right flight, the app sends those positions to a dedicated `flight` device in Reitti. The author can then look at them in Reitti's Workbench. A second confirmation stitches them into the main timeline between takeoff and touchdown. Inside that window, the flight points replace the phone's points.

There is no live tracking, no new screen in the rider UI and no background job. The expected cost is about $0.017 per flight, which AeroAPI's free $5 of monthly usage covers.

## The Problem

The phone is in airplane mode during a flight, so Reitti, which records the phone's location, misses the flight. The result is one of two things:

*   Some trips leave a gap from the departure airport to the arrival airport.
*   On others, a few stale fixes from the departure airport sit inside the flight window, followed by a straight jump to the destination.

The author has never had a recorded flight path in their location history.

Flight-tracking services record each flight's real path from the transponder signals the plane sends out. AeroAPI's Personal tier sells that data per call, with no monthly minimum. It returns the track for a flight number and date for flights up to 10 days in the past.

Two tests run on 2026-12-15 (results in `concepts_brief.md`) showed:

*   **AeroAPI returns usable tracks.** The short-haul ICN→NRT flight had a point every 30 s. The trans-Pacific ICN→LAX flight had a 90-minute gap over the ocean. Each track runs from takeoff to touchdown only, with no taxiing. The gate and runway times are filled in.
*   **Reitti accepts the result.** The current develop build stitches a `flight` device in over a time window. It keeps all points at airliner speed and dedupes a repeated push. Stitching the `Default` device back over the same window undoes it.
*   **Pushed points cannot be deleted.** Reitti refuses to delete a device that has ever received points, and it has no way to delete individual points. A wrong track can be hidden but stays stored.

## Goals

*   **G1: Log a flight from the phone.** The author can log one of their own flights from an iOS Shortcut by entering the flight number (as printed on the boarding pass, or a codeshare number), the departure date in origin-airport local time, and optionally the departure time. No new rider-UI screen is needed.
*   **G2: Make the match unambiguous.** Each request ends with exactly one operating flight, or with a short list to pick from when the number and date match zero or several flights. The app never guesses.
*   **G3: Confirm before any point is sent.** The app shows the matched flight (airline, route, takeoff and touchdown times) and a summary of the track before any point is sent to Reitti. This is needed because pushed points can never be deleted.
*   **G4: Fetch within the 10-day limit, with capped cost.** Paid calls happen only when the author asks to look up or re-fetch a flight. There are at most 4 paid calls per flight, and each one is counted. Once the 10-day window has passed, the app returns a clear "past the 10-day window" error and makes no call.
*   **G5: Keep the raw data.** The raw AeroAPI responses are stored permanently at fetch time. Every later step reads the stored copy and makes no further AeroAPI call.
*   **G6: Send only real positions.** The app drops projected (`P`) positions. Oceanic, datalink and space-based positions (`O`, `D`, `S`) are sent as lower accuracy (100 m), and all others at 50 m. Gaps stay empty, with no interpolation.
*   **G7: Stitch from takeoff to touchdown.** The window runs from `actual_off` to `actual_on` + 1 s. If either time is missing, the window falls back to the first or last track point. The app records which source it used. The phone's taxiing and gate points outside the window stay untouched.
*   **G8: Allow review and undo.** The author can look at the pushed points in Reitti's Workbench before committing. After committing, the author can undo with one call that stitches the `Default` device back over the same window.
*   **G9: Report every step's result.** Each step returns a result a Shortcut can show: matched, needs a choice, pushed N points, committed, undone, or failed with a reason the author can act on. Commit success is confirmed by checking Reitti's job status, not assumed.
*   **G10: Stay off when not configured.** With no `AEROAPI_KEY` or no `flight` device token set, `/api/flights*` returns 503 and nothing else in the app changes.

## Non-Goals

*   Live tracking, a live map, in-flight alerts, or push notifications of any kind.
*   Other people's flights, more than one user, bulk import of past flights, or reading bookings from email or a calendar.
*   A flight screen in the Next.js rider UI. Review happens in Reitti's Workbench.
*   A background job that fetches flights on its own. The author enters each flight after landing, within 9 days.
*   Great-circle fill, interpolation, or using AeroAPI's projected positions.
*   Gate-to-gate stitching. Gate times are stored for information only.
*   Deleting pushed points from Reitti. Reitti does not support it, and undo hides them instead.
*   A second flight-data provider in code. Flightradar24 stays a documented manual fallback for flights older than 10 days.
*   Any change to the subway journey state machine (`JourneyManager`), the `journeys` and `points` tables, or the rider UI's journey hooks.
*   Sending altitude to Reitti, editing or trimming points, or linking the legs of a connecting trip. Each leg is logged on its own.

## Open Questions

*   **Overland on the live Reitti (5.13.4)**: Spike 2b tested Overland batch ingest on the reitti-dev `develop` build only. The source for 5.13.4 has the same controller and batching path, but nobody has watched it run. The first real flight is the check: push, look at it in the Workbench, then commit. See the Verification Plan.

## Critical User Journeys (CUJs)

### CUJ 1: Log a short-haul flight

*   **Given**: `AEROAPI_KEY`, `REITTI_FLIGHT_TOKEN`, `REITTI_FLIGHT_DEVICE_ID` and `REITTI_DEFAULT_DEVICE_ID` are set. The author landed at NRT on KE703 two days ago, and their phone is on the tailnet.
*   **When**:
    1.  The author runs the "Log flight" Shortcut and enters `KE703` and `2026-12-14`.
    2.  The author checks the summary and runs "Send flight to Reitti".
    3.  The author looks at the points in Reitti's Workbench, then runs "Commit flight".
*   **Then**:
    *   Step 1 returns `review`, showing KAL703 ICN→NRT, the takeoff and touchdown times, 240 points and a longest gap under 1 min.
    *   Step 2 returns `pushed` with 240 points.
    *   Step 3 returns `committed` once Reitti's job reports `COMPLETED`.
    *   On Reitti's main timeline, the flight points sit between takeoff and touchdown, and the phone's taxi points sit on either side.

### CUJ 2: The flight number matches several flights

*   **Given**: The number and date match two operating flights, for example two KE703 rotations on the same day, or a codeshare number that maps to two flights.
*   **When**: The author runs "Log flight".
*   **Then**:
    *   The reply is `needs_choice` with a numbered list of candidates (number, route, scheduled departure in origin local time).
    *   The author picks one, and the Shortcut calls `POST /api/flights/{id}/choose`.
    *   Only then is the track fetched, and the flight continues as in CUJ 1.

### CUJ 3: The wrong flight was committed

*   **Given**: A flight is `committed`, and the author sees that the path or the window is wrong.
*   **When**: The author runs "Undo flight".
*   **Then**:
    *   The app commits the `Default` device over the same window and returns `pushed`.
    *   The phone's points come back on the main timeline.
    *   The flight points stay hidden on the `flight` device. Reitti cannot delete them.

### CUJ 4: Too late

*   **Given**: The flight departed 11 days ago.
*   **When**: The author runs "Log flight".
*   **Then**:
    *   The reply is a 422 error saying "past AeroAPI's 10-day window; Flightradar24 is the manual fallback".
    *   The app makes no AeroAPI call and creates no row.

## Technical Plan (Architecture)

### Shape

The feature is a small, self-contained part of the existing app. It has three parts:

*   **`app/aeroapi.py`**: the AeroAPI client. It makes two calls: look up flights by number, and fetch a flight's track. It returns the parsed JSON and raises `AeroApiError` with a reason the author can act on.
*   **`app/flights.py`**:
    *   pure functions that pick the candidate flights, turn the stored track into points, work out the window, and compute the summary
    *   async service functions for each step (create, choose, push, commit, undo) that read and write the `flights` table
*   **`app/reitti.py`**: two additions:
    *   `push_points_bulk`, which sends all points in one request to Reitti's Overland endpoint
    *   job tracking for `commit_workbench_patch`, which today ignores the job id Reitti returns

The routes live in `app/api.py` under `/api/flights`, matching the "all HTTP routes in api.py" convention in AGENTS.md. Flights share the SQLite file but have their own table, and they never touch `JourneyManager`, `journeys` or `points`.

```mermaid
flowchart LR
  S[iOS Shortcut] -->|POST /api/flights| A[api.py]
  A --> F[flights.py]
  F -->|lookup + track, at most 4 paid calls| X[AeroAPI]
  F -->|raw JSON, state| D[(SQLite: flights)]
  S -->|POST /id/push| A
  F -->|one Overland batch| R[Reitti: flight device]
  S -->|POST /id/commit or /undo| A
  F -->|workbench commit + job poll| R
  R --> T[Main timeline]
```

### States

```mermaid
stateDiagram-v2
  [*] --> needs_choice: 0 or 2+ candidates
  [*] --> review: exactly 1 landed candidate, track fetched
  needs_choice --> review: choose
  review --> pushed: push
  pushed --> committed: commit (60 s or more after push)
  committed --> pushed: undo
  needs_choice --> [*]: delete
  review --> [*]: delete
```

*   A failure never moves the state. The row keeps its state and records `last_error` and `last_error_reason`, and the reply carries the same reason. Every step can be retried safely:
    *   Reitti ignores a point it already has for the same device and time.
    *   Committing the same window again gives the same result.
*   No step runs in the background, so a restart cannot leave a flight half-done. A push or commit interrupted by a restart is simply retried.
*   **Rejecting a flight** (decided by the author): `DELETE /api/flights/{id}` deletes the row, raw JSON included. It is only allowed in `needs_choice` or `review`, and returns 409 once the flight is `pushed` or `committed`. Those points stay in Reitti permanently, so their record must stay too.

### Step by step

1.  **Create: `POST /api/flights {number, date, time?}`.**
    *   **Validation:** `number` must match `^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$`. The date must be no more than 9 days in the past and not in the future. If it's too old, return 422 with no call.
    *   **Lookup** (paid call 1): `GET /flights/{number}?start=…&end=…`. The range is the entered date ±1 day in UTC.
    *   **Choosing the candidate:** keep flights whose scheduled departure, in the origin airport's local zone, falls on the entered date. If a time was given, keep those within ±3 h of it.
    *   **Result:**
        *   No candidates, or several: save the row as `needs_choice` with the candidates in the reply.
        *   One candidate that hasn't landed (`actual_on` empty): return 409 "not landed yet" and save nothing.
        *   One candidate that was cancelled (`cancelled: true`): return 409 "flight was cancelled" and save nothing.
        *   A diverted candidate (`diverted: true`) goes through like any other flight (decided by the author). The track and window are real, and the `message` adds "diverted". Which airport AeroAPI reports as `destination` for a diverted flight hasn't been checked, so the reply only names airports it can read from the JSON.
        *   One candidate that has landed: fetch its track (paid call 2), save `lookup_json` and `track_json`, and set the state to `review`.
2.  **Choose: `POST /api/flights/{id}/choose {fa_flight_id}`.** Only allowed in `needs_choice`, and the id must be one of the stored candidates. It fetches the track (a paid call) and moves to `review`.
3.  **Push: `POST /api/flights/{id}/push`.** Allowed in `review`, and in `pushed` as a retry.
    *   It derives points from the stored `track_json`, sends them to the `flight` device's token in one Overland request, and stores `pushed_points` and `pushed_at`.
    *   Batches go up to 2,000 points per request. Spike 2b sent 1,844 points in 0.25 s.
4.  **Commit: `POST /api/flights/{id}/commit`.** Allowed in `pushed`.
    *   It refuses with 409 "Reitti is still storing the points; try again in a minute" while `now - pushed_at < 60 s`. See the race below.
    *   It calls the Workbench commit for the `flight` device over `[window_start, window_end)` and stores the returned `jobId`.
    *   It polls `GET /api/v2/workbench/jobs/{jobId}` every 2 s for up to 60 s, until `done`.
    *   `success: true` moves the flight to `committed`. A failure or a timeout leaves it in `pushed` with the error recorded.
5.  **Undo: `POST /api/flights/{id}/undo`.** Allowed in `committed`. It runs the same commit and polling, but with `deviceId = REITTI_DEFAULT_DEVICE_ID`, and moves back to `pushed`. Spike 2b confirmed that the `flight` device's token can commit either device.
6.  **Delete: `DELETE /api/flights/{id}`.** Allowed only in `needs_choice` or `review`; see States.
7.  **Read: `GET /api/flights/{id}` and `GET /api/flights`.** These return the summary and list the most recent flights. They never make a paid call.

Every reply includes a short `message` string that a Shortcut can show in "Show Result" as-is. One example is `"KAL703 ICN→NRT · off 11:17 KST · on 13:08 JST · 240 pts · longest gap 0.8 min · review"`. The reply also has structured fields that later Shortcut steps can use.

### Turning the track into points and a window

*   **Which positions are sent:**
    *   positions with `update_type = P` are dropped
    *   `O`, `D` and `S` positions get `horizontal_accuracy = 100`, and all others get 50
    *   timestamps are converted to whole seconds
*   **The window:**
    *   **Start:** `actual_off`, or else the first point.
    *   **End:** `actual_on` + 1 s, or else the last point + 1 s.
    *   **Source:** `window_source` records which pair was used: `off_on`, `off_last`, `first_on` or `first_last`.
*   **Summary:** the point count by type, the longest gap with its position, and the gate times (shown for information only).
*   **Timezones and the date line:**
    *   **What AeroAPI returns:** every time is ISO-8601 UTC with a `Z` suffix. That covers each track position, `scheduled_out` and the `actual_out/off/on/in` times. For example, KE17's positions on either side of the 180° meridian read `2026-12-14T10:24:20Z` and `…:26Z`.
    *   **Storage:** the app converts every time to epoch seconds, which have no time zone. So crossing time zones or the date line never shifts or reorders points. The window, the Overland push (sent as UTC `Z` strings) and Reitti's `timestamptz` columns all use the same absolute instant. Spike 2 committed KE17 (ICN→LAX, crossing 180°) with all 461 points in order.
    *   **Local time is used in only two places:**
        *   *Input:* the date and time the author enters are read in the origin airport's zone (`origin.timezone`, e.g. `Asia/Seoul`) to pick the candidate. KE17 departs 14 Dec in Seoul and lands earlier on the clock in Los Angeles; matching only ever uses the origin's local date.
        *   *Display:* the `message` text shows takeoff in the origin's zone and touchdown in the destination's zone (`destination.timezone`, e.g. `America/Los_Angeles`). Reitti shows the same points in its own user timezone setting.
    *   **Longitude at the date line:** longitude jumps from +180 to −180 there. This only affects drawing a line on a map. Reitti receives each point separately, so it doesn't matter for storage.

### Data model

The table lives in subway-tracker's own SQLite file (`data/tracker.db`). The app never reads or writes Reitti's Postgres database. It reaches Reitti only through Reitti's HTTP API (Overland ingest, Workbench commit, job status). The direct Postgres queries in the spike scripts were there only to check the results.

A new table is added to `SCHEMA` with `CREATE TABLE IF NOT EXISTS`. It adds only, so rolling back means ignoring the table.

```sql
CREATE TABLE IF NOT EXISTS flights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    state TEXT NOT NULL,                 -- needs_choice | review | pushed | committed
    number_input TEXT NOT NULL,
    date_input TEXT NOT NULL,            -- YYYY-MM-DD, origin local
    time_input TEXT,                     -- HH:MM, origin local
    candidates_json TEXT,                -- trimmed candidate list for needs_choice
    fa_flight_id TEXT,
    lookup_json TEXT,                    -- raw AeroAPI /flights response
    track_json TEXT,                     -- raw AeroAPI /track response
    window_start INTEGER,                -- epoch s
    window_end INTEGER,                  -- epoch s, exclusive
    window_source TEXT,
    api_calls INTEGER NOT NULL DEFAULT 0,
    pushed_points INTEGER,
    pushed_at INTEGER,
    commit_job_id TEXT,
    committed_at INTEGER,
    last_error TEXT,
    last_error_reason TEXT
);
```

The airline, route and gate times are read from `lookup_json` when needed rather than copied into columns. At a few flights a year, reading the JSON costs nothing, and it keeps the schema to what the state machine needs.

### Reitti findings this plan depends on (Spike 2 and 2b on reitti-dev, develop `34d16a6`)

*   **Stitching works.** It replaces the phone's points only inside the window, keeps 100% of points at about 1,200 km/h, and gives the same result when run twice.
*   **Overland batch ingest works.** `POST /api/v1/ingest/overland?token=…` with `{"locations": [GeoJSON Feature…]}` goes through the same batching path and device-token handling as the OwnTracks endpoint. It accepted 1,844 points in one request (0.25 s), ignored points it already had (including ones first sent through OwnTracks), and kept `horizontal_accuracy` and `altitude`.
*   **Committing too soon loses points.** Committing straight after a batch push put only 400 of 461 points on the timeline. The missing 61 were stored on the device a few seconds later, but they stayed off the timeline until a second commit, which brought all 461 back. The 60 s guard on commit avoids this. In the real flow, the Workbench review sits between push and commit anyway, so the guard rarely triggers.
*   **The `flight` device can't be deleted.** Deleting it in Reitti fails once it holds any points (foreign key `staging_location_points_device_id_fkey`). That is why undo re-commits the `Default` device instead.

### Configuration and protection

*   **New settings:**
    *   `aeroapi_key`, sent as the `x-apikey` header
    *   `reitti_flight_token`
    *   `reitti_flight_device_id`
    *   `reitti_default_device_id`, default `"1"`

    The existing `reitti_url` is reused.
*   **Feature switch:** `flights_enabled` is true only when the key, the flight token and the flight device id are all set. Otherwise every `/api/flights*` route returns 503.
*   **Access:** the routes have no login of their own, the same as the rest of the API. Access relies on the existing setup: the app listens on 127.0.0.1, and Tailscale Serve provides HTTPS on the tailnet.
*   **Cost cap:** `api_calls` is incremented before each AeroAPI request. A request that would exceed 4 is refused with 429 "paid call limit reached for this flight". There are no automatic retries against AeroAPI.
*   **Logging:** logs name the AeroAPI endpoint, the flight row id, the HTTP status and the running call count. They never include the key. Log lines use the words "flight push" and "flight commit", so they don't match the Grafana panels that count "pushed to Reitti".

## Alternatives Considered

### Alternative A: Model a flight as a subway journey in `journey.py`

*   **Pros**: Reuses the existing journey state machine, the push task and the retry UI.
*   **Cons**:
    *   Only one journey can be active, and starting the next ride cancels any journey that isn't completed.
    *   Every journey shares a single `_push_task`.
    *   `itinerary_json` is NOT NULL and gets parsed as a subway itinerary.
    *   `points.journey_id` is a foreign key to `journeys`.
*   **Reason for Rejection**: Rejected during brainstorming: the journey model fights a flight at every one of these points. A separate module and table avoids all of them.

### Alternative B: A flight screen in the Next.js rider UI

*   **Pros**: Has its own review map (gap-aware line, safe at the 180° meridian) and stays in the same app as the subway UI.
*   **Cons**:
    *   Adds a form, a map component, Vitest and Playwright tests, and state handling in the UI.
    *   A new static-export page returns 404 on reload under `StaticFiles(html=True)`.
*   **Reason for Rejection**: Rejected by author: an API plus an iOS Shortcut covers a few flights a year with no frontend work, and Reitti's Workbench already shows the pushed points.

### Alternative C: A command-line tool on the server

*   **Pros**: About 100 lines, with no routes or table.
*   **Cons**: It has to be run on the server, so meeting the 10-day limit depends on being at a terminal.
*   **Reason for Rejection**: Rejected by author in favour of entering the flight from the phone.

### Alternative D: Enter the flight before the trip and fetch it with a background job

*   **Pros**: The 10-day limit can never be missed by forgetting.
*   **Cons**:
    *   Needs a restart-safe loop in `lifespan`, a `next_attempt_at` column and retry rules.
    *   AeroAPI only accepts dates up to 2 days ahead, so a flight entered earlier would have to be looked up later anyway.
*   **Reason for Rejection**: Rejected by author: entering the flight after landing, within 9 days, needs no background job.

### Alternative E: Push one point per request (the existing OwnTracks client), inside the request or in the background

*   **Pros**: Reuses `push_points` unchanged, and its retry and dedup behaviour is already proven on the live Reitti.
*   **Cons**:
    *   At about 80 ms per point, KE17 takes 37 s, and a dense long-haul track could take 2 minutes or more. That likely outlasts an iOS Shortcut's request timeout.
    *   Running it in the background would add `pushing` and `push_failed` states, a status endpoint and restart handling.
*   **Reason for Rejection**: Rejected by author in favour of one Overland batch request. Spike 2b showed it takes under a second, dedupes the same way, and keeps accuracy.

### Alternative F: Replace the phone's points gate to gate

*   **Pros**: Matches the boarding pass and covers the whole time away from the gate.
*   **Cons**: AeroAPI tracks contain no taxi or ground points. A gate-to-gate window would delete 20 to 35 minutes of the phone's taxi GPS per flight and put nothing in its place.
*   **Reason for Rejection**: Rejected by author after inspecting the Spike 1 data. The window runs from takeoff to touchdown.

### Alternative G: Push to the existing `korean-subway` device (id 3)

*   **Pros**: No new token or device id in the config.
*   **Cons**:
    *   Flight points get mixed with subway points.
    *   Reitti can't delete a device's points, so the two could never be told apart cleanly later.
*   **Reason for Rejection**: Rejected by author in favour of a dedicated `flight` device, matching the existing per-mode devices (`korean-subway`, `car-travel`).

### Alternative H: Other flight-data sources

| Source | Rejected because |
|---|---|
| AeroAPI Standard | Has a $100/month minimum, which doesn't fit a few flights a year. |
| Flightradar24 Explorer as the main source | A $9/month subscription rather than pay-per-use. It is kept as the documented manual fallback for flights older than 10 days. |
| OpenSky Network | No gate or runway times and no lookup by flight number. Tracks are simplified to as little as one point per 15 minutes, and ground-only receivers leave large ocean gaps. |
| AeroDataBox, AirLabs, aviationstack | Give only status and schedules, with no historical tracks. |
| ADS-B Exchange history | Needs an enterprise contract. |
| Korean public APIs (data.go.kr ICN and KAC) | Cover only the Korean end, from 3 days before to 6 days after, and need two more keys. AeroAPI already returns the gate and runway times. |

### Alternative I: Fill ocean gaps with a great-circle line

*   **Pros**: Gives a continuous line on the map.
*   **Cons**: The filled-in points would be invented, not recorded.
*   **Reason for Rejection**: Rejected by author: Reitti should hold real positions only.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security and privacy:**
    *   `AEROAPI_KEY` and `REITTI_FLIGHT_TOKEN` are read only from `.env`. They are never logged and never returned in a reply.
    *   The routes have no login of their own, the same as the rest of the API. The app listens on `127.0.0.1:8081` and is reached through Tailscale Serve.
*   **Cost:**
    *   Normal use is 2 paid calls per flight, about $0.017.
    *   A hard cap of 4 calls per flight puts the worst case at about $0.05.
    *   No call is ever made automatically, on a timer, on page load or on retry.
*   **Speed:**
    *   Create takes two AeroAPI calls, about 1 to 2 s.
    *   Push is one Overland request, under 1 s for about 2,000 points.
    *   Commit and undo wait up to 60 s for Reitti's job, usually a few seconds.
    *   Every reply is designed to come back within an iOS Shortcut's wait.
*   **Rollout and rollback:**
    *   **Off by default:** the feature stays off until the three flight settings are present.
    *   **Schema:** the schema change only adds a table.
    *   **Rollback:** remove the settings, or deploy the previous image. The `flights` table is then ignored.
    *   **Reitti:** points already pushed stay in Reitti whatever happens to the app. Undo hides them.

--------------------------------------------------------------------------------

### Additional Resources

*   `concepts_brief.md`: the brainstorm brief, Goldfish review, and Spike 1 and Spike 2 results.
*   `flight_api_research.md`: provider prices, limits and coverage.
*   `docs/api-samples/aeroapi/`: recorded AeroAPI responses (KE17, KE703, DL7835 codeshare, two tracks).
*   `flight_tracks_map.html`: a map of the two spike tracks, with gaps and point types.
*   Reitti source (`~/Documents/server/reitti`): `OverlandIngestionApiController`, `WorkbenchApiController`, `V116__adjust_location_view_for_h3_cells.sql`.

### Future Improvements

*   **Altitude:** Overland accepts `altitude`, and Spike 2b showed Reitti stores it. Sending it would be a one-field change once there is a reason to want it in Reitti.
*   **Report the Reitti device-delete bug upstream:** deleting a device that has received points fails on the `staging_location_points_device_id_fkey` foreign key.
*   **A static review page:** if reviewing in the Workbench turns out to be awkward on a phone, `flight_tracks_map.html` could become a page the app serves.
*   **Flightradar24 fallback in code:** only if flights older than 10 days keep happening.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Target Files to Create/Modify

#### 1. `app/config.py` (Modify)

*   **Type / Scope**: Settings.
*   **Proposed Changes**:
    *   Add four fields:
        *   `aeroapi_key: str = ""`
        *   `reitti_flight_token: str = ""`
        *   `reitti_flight_device_id: str = ""`
        *   `reitti_default_device_id: str = "1"`
    *   Add a property `flights_enabled`. It returns `bool(self.reitti_url and self.aeroapi_key and self.reitti_flight_token and self.reitti_flight_device_id)`, following the `web_push_enabled` pattern.

#### 2. `app/aeroapi.py` (Create)

*   **Type / Scope**: Python HTTP client, `httpx.AsyncClient` with a 20 s timeout.
*   **Proposed Changes**:
    *   `BASE_URL = "https://aeroapi.flightaware.com/aeroapi"`.
    *   `class AeroApiError(Exception)` with `reason` set to one of `authentication`, `not_found`, `rate_limited`, `connection` or `http`.
    *   `async def lookup_flights(key: str, ident: str, start: datetime, end: datetime) -> dict`: `GET /flights/{ident}` with `start`/`end` as ISO-8601 UTC and header `x-apikey`. Returns the parsed JSON.
    *   `async def fetch_track(key: str, fa_flight_id: str) -> dict`: `GET /flights/{fa_flight_id}/track`. Never sends `include_estimated_positions`.
    *   Status mapping: 401 and 403 → `authentication`, 404 → `not_found`, 429 → `rate_limited`, other non-2xx → `http`, and `httpx.HTTPError` → `connection`.
    *   No retries, because every call is paid.

#### 3. `app/flights.py` (Create)

*   **Type / Scope**: Python module with pure functions and async service functions.
*   **Proposed Changes**:
    *   **Constants:**
        *   `MAX_API_CALLS = 4`
        *   `MAX_AGE_DAYS = 9`
        *   `COMMIT_GUARD_SECONDS = 60`
        *   `TIME_TOLERANCE = timedelta(hours=3)`
        *   `ESTIMATED_TYPES = {"O", "D", "S"}`
        *   `DROPPED_TYPES = {"P"}`
        *   `OVERLAND_BATCH = 2000`
    *   **`class FlightError(Exception)`**: carries `status` (an HTTP code), `reason` (a short slug) and `message` (text a person can read). The routes turn it into `HTTPException(status, {"reason", "message"})`.
    *   **Pure functions** (unit-tested against `docs/api-samples/aeroapi/`):
        *   `validate_input(number: str, date: date, now: datetime) -> str`. Upper-cases and checks `number` against `^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$`. Raises a 422 `FlightError` when the date is in the future or more than `MAX_AGE_DAYS` old.
        *   `pick_candidates(lookup_json: dict, date: date, time: time | None) -> list[dict]`. Keeps flights whose `scheduled_out`, converted to `origin.timezone`, falls on `date`. If `time` is set, it also keeps only those within `TIME_TOLERANCE`.
        *   `derive_points(track_json: dict) -> list[TrackPoint]`:
            *   drops `DROPPED_TYPES`
            *   sets `estimated = update_type in ESTIMATED_TYPES`
            *   converts `ts` to whole epoch seconds
            *   sorts by `ts` and removes duplicate seconds
        *   `resolve_window(flight_json: dict, points: list[TrackPoint]) -> tuple[int, int, str]`. Implements the `off_on`, `off_last`, `first_on` and `first_last` fallback order. The end is exclusive (+1 s).
        *   `summarize(flight_json: dict, track_json: dict, window) -> dict`. Returns the operator, route, takeoff and touchdown in each airport's zone, the gate times, the point counts by type, the longest gap (minutes, with its start time), and the diverted flag.
        *   `message(summary: dict, state: str) -> str`. Builds the one-line text shown in the Shortcut.
    *   **Service functions**, all `async def …(db, settings, …) -> dict`, each returning the summary payload:
        *   `create(db, settings, number, date, time, now)`:
            1.  validate
            2.  bump the call counter with a cap check (on an in-memory counter, because the row doesn't exist yet)
            3.  `lookup_flights` over the origin-local date ±1 day in UTC
            4.  `pick_candidates`
            5.  branch: 0 or 2+ → insert `needs_choice`. 1 cancelled → 409. 1 not landed → 409. 1 landed → `fetch_track`, insert `review` with `api_calls = 2`.
        *   `choose(db, settings, flight_id, fa_flight_id)`: checks the state is `needs_choice` and that the id is among the stored candidates, enforces the cap, calls `fetch_track`, and updates the row to `review`.
        *   `push(db, settings, flight_id)`: checks the state is `review` or `pushed`, runs `derive_points(track_json)`, calls `reitti.push_points_overland` with the flight token, and stores `pushed_points` and `pushed_at` with state `pushed`.
        *   `commit(db, settings, flight_id, now)`: checks the state is `pushed` and that `now - pushed_at >= COMMIT_GUARD_SECONDS` (409 otherwise). It calls `reitti.commit_workbench_patch(..., device_id=settings.reitti_flight_device_id)` and then `reitti.wait_for_workbench_job`. On success it moves to `committed`; on failure it stores `last_error`, `last_error_reason` and the job id, and stays `pushed`.
        *   `undo(db, settings, flight_id)`: checks the state is `committed`. It runs the same commit and wait with `device_id=settings.reitti_default_device_id` (still the flight token), then moves to `pushed`.
        *   `delete(db, flight_id)`: allowed only in `needs_choice` or `review`. It deletes the row.
        *   `get(db, flight_id)` and `list_recent(db, limit=20)`: make no paid calls.
    *   **Cap enforcement**: `db.increment_flight_api_calls(id)` runs before each paid call and raises a 429 `FlightError` when the count would go past `MAX_API_CALLS`.
    *   **Logging**: `logger.info("flight lookup %s row=%s status=%s calls=%s", ...)`, plus `"flight push"`, `"flight commit"` and `"flight undo"` lines. The key and token are never logged.

#### 4. `app/db.py` (Modify)

*   **Type / Scope**: SQLite persistence.
*   **Proposed Changes**:
    *   Append the `flights` table from the Technical Plan to `SCHEMA`, with `CREATE TABLE IF NOT EXISTS`.
    *   Add methods:
        *   `insert_flight(**cols) -> int`
        *   `get_flight(id) -> dict | None`
        *   `list_flights(limit) -> list[dict]`
        *   `update_flight(id, **cols)`, which always sets `updated_at`
        *   `delete_flight(id)`
        *   `increment_flight_api_calls(id) -> int`
    *   All use short transactions, following the existing style. JSON columns are stored as text and parsed in `flights.py`.

#### 5. `app/reitti.py` (Modify)

*   **Type / Scope**: Reitti HTTP client.
*   **Proposed Changes**:
    *   Add `async def push_points_overland(base_url, token, points: list[TrackPoint]) -> int`:
        *   POSTs `{url}/api/v1/ingest/overland` with `params={"token": token}` and body `{"locations": [Feature…]}`, in chunks of 2,000.
        *   Each Feature is `{"type": "Feature", "geometry": {"type": "Point", "coordinates": [lon, lat]}, "properties": {"timestamp": "<UTC Z>", "horizontal_accuracy": ACC_ESTIMATED if estimated else ACC_REAL}}`.
        *   Raises `ReittiError` with reason `authentication`, `rejected` or `connection`, carrying `sent_points` so a retry is possible. A retry is safe because Reitti ignores duplicates.
        *   Returns the number of points sent.
    *   Change `commit_workbench_patch` to return `data.get("jobId")`. The existing caller, `JourneyManager.commit_to_timeline`, ignores the return value, so subway behaviour does not change.
    *   Add `async def wait_for_workbench_job(base_url, token, job_id, *, timeout=60, interval=2) -> None`. It polls `GET /api/v2/workbench/jobs/{job_id}` with `X-API-Token` until `done`. It raises `ReittiError(reason="rejected")` when `success` is false, and `ReittiError(reason="timeout")` after `timeout`.

#### 6. `app/models.py` (Modify)

*   **Type / Scope**: Pydantic models.
*   **Proposed Changes**:
    *   Add `CreateFlightRequest(number: str, date: date, time: time | None = None)`.
    *   Add `ChooseFlightRequest(fa_flight_id: str)`.
    *   Replies are plain dicts built by `flights.summarize` plus `id`, `state`, `message` and `candidates`, so no response model is added.

#### 7. `app/api.py` (Modify)

*   **Type / Scope**: FastAPI routes.
*   **Proposed Changes**:
    *   Add the routes `POST /api/flights`, `POST /api/flights/{id}/choose`, `POST /api/flights/{id}/push`, `POST /api/flights/{id}/commit`, `POST /api/flights/{id}/undo`, `DELETE /api/flights/{id}`, `GET /api/flights/{id}` and `GET /api/flights`.
    *   Each route calls a small helper first that raises 503 `{"reason": "disabled"}` when `not settings.flights_enabled`.
    *   Each route then calls the matching `flights.*` function with `request.app.state.manager.db`, the same db handle that existing routes reach through the manager.
    *   `FlightError`, `AeroApiError` and `ReittiError` are mapped to `HTTPException` with `{"reason", "message"}`. AeroAPI and Reitti connection errors become 502.

#### 8. `.env.example` (Modify)

*   **Type / Scope**: Configuration template.
*   **Proposed Changes**: Add `AEROAPI_KEY=`, `REITTI_FLIGHT_TOKEN=`, `REITTI_FLIGHT_DEVICE_ID=` and `REITTI_DEFAULT_DEVICE_ID=1`, with a one-line comment that flights stay off until the first three are set.

#### 9. `tests/conftest.py` (Modify)

*   **Type / Scope**: Test fixtures.
*   **Proposed Changes**: Add an autouse fixture, `no_live_aeroapi`, that monkeypatches `app.flights.aeroapi.lookup_flights` and `fetch_track`. The fakes fail with `AssertionError("live AeroAPI call in test")` unless a test patches them again. This follows the `no_live_subway_feed` pattern, so paid calls can never leak from tests.

#### 10. `tests/test_aeroapi.py` (Create)

*   **Type / Scope**: Unit tests (respx).
*   **Proposed Changes**:
    *   `lookup_flights` sends the `x-apikey` header, the ident and the ISO-8601 `start`/`end`.
    *   `fetch_track` hits the right path and never sends `include_estimated_positions`.
    *   The status mapping matches the table in item 2.
    *   There is no retry: one request per call, checked with `respx` call counts.

#### 11. `tests/test_flights.py` (Create)

*   **Type / Scope**: Unit and service tests, using a `tmp_path` SQLite db and respx for Reitti.
*   **Proposed Changes**:
    *   **Pure functions:**
        *   `pick_candidates` on `flights_KE703_iata.json` for 2026-12-14 returns exactly `KAL703-1797037516-schedule-1473p`.
        *   `flights_DL7835_codeshare.json` resolves to KAL17.
        *   The ±3 h time filter works.
        *   A date matched in origin-local time picks the right flight across the UTC day boundary.
    *   **`derive_points`:**
        *   KE17 gives 461 points: `O` estimated, `A`/`Z`/`X` real.
        *   A synthetic `P` point is dropped.
        *   The output is sorted, with no duplicate seconds.
    *   **`resolve_window`:** all four fallback paths. With `off_on` on KE17, the window is `actual_off` to `actual_on` + 1 s.
    *   **`summarize` and `message`:** KE17 shows a longest gap of about 90 min, takeoff in KST and touchdown in PST. The diverted flag appears in the text.
    *   **Service paths:**
        *   create gives `review` with `api_calls == 2`
        *   ambiguous input gives `needs_choice`
        *   11 days old gives 422 with no call
        *   not landed gives 409 with no row
        *   cancelled gives 409
        *   the 5th paid call gives 429
        *   push sends one Overland request whose body has 461 features with accuracy 50 or 100
        *   commit within 60 s of push gives 409
        *   commit polls the job to `COMPLETED` and moves to `committed`
        *   a commit job with `success: false` stays `pushed` with `last_error`
        *   undo posts `deviceId = REITTI_DEFAULT_DEVICE_ID` with the flight token
        *   delete works in `review` and gives 409 in `pushed`

#### 12. `tests/test_reitti.py` (Modify)

*   **Type / Scope**: Unit tests (respx).
*   **Proposed Changes**:
    *   `push_points_overland`: the body shape, the token query parameter, chunking at 2,000, and auth failure raising `authentication`.
    *   `commit_workbench_patch` returns the `jobId`.
    *   `wait_for_workbench_job`: success, `success: false`, and timeout (with a short `timeout`/`interval`).

#### 13. `tests/test_api_routes.py` (Modify)

*   **Type / Scope**: Route tests.
*   **Proposed Changes**:
    *   All `/api/flights*` routes return 503 when `flights_enabled` is false.
    *   With settings enabled and `app.flights` functions monkeypatched, each route returns the service payload.
    *   `FlightError` maps to its status with `{"reason", "message"}`.

#### 14. `README.md` (Modify)

*   **Type / Scope**: Operator documentation.
*   **Proposed Changes**:
    *   Add a "Data sources" table row: `FlightAware AeroAPI GET /flights/{ident}, /flights/{id}/track`, used for logging the author's own flight tracks (pay per call, about $0.017 per flight).
    *   Add a Reitti row for `POST /api/v1/ingest/overland` and `POST /api/v2/workbench/commit`.
    *   Add a "Flight logging" section covering:
        *   setup: create a `flight` device in Reitti Settings → Devices, copy its token and id, and set the four `.env` values
        *   the Shortcut: one menu Shortcut with Log, Choose, Send, Commit, Undo and Delete, each calling the matching endpoint over the tailnet and showing `message`
        *   the 10-day limit and the Flightradar24 fallback
        *   the cost and the 4-call cap
        *   the 60 s wait before commit
        *   that undo hides points and Reitti cannot delete them
        *   that cancelled flights are refused and diverted flights are logged
    *   Add the limits to "Notes / limitations".

#### 15. `AGENTS.md` (Modify)

*   **Type / Scope**: Agent documentation.
*   **Proposed Changes**:
    *   Add `aeroapi.py` and `flights.py` to the Layout block.
    *   Add a short "Flight logging" section with:
        *   the state machine and allowed transitions
        *   that flights never touch `JourneyManager`, `journeys` or `points`
        *   the `no_live_aeroapi` test guard
        *   that `docs/api-samples/aeroapi/` holds the fixtures
        *   that pushed flight points can't be deleted from Reitti
        *   log wording that avoids the Grafana "pushed to Reitti" counters

#### 16. `docs/api-samples/README.md` (No change)

*   **Type / Scope**: Fixtures index.
*   **Proposed Changes**: None. The AeroAPI rows were added during Spike 1. If a diverted flight is ever captured, add its sample and a row then.

### Verification Plan

*   **Unit and service tests**: `uv run pytest`. This covers the new `tests/test_aeroapi.py` and `tests/test_flights.py` and the modified `tests/test_reitti.py` and `tests/test_api_routes.py`, all with the network mocked.
*   **Frontend**: no frontend change, so `npm test` and `npm run build` are not needed. Run them only if a shared file is touched by accident.
*   **Linting**: the repo has no lint config; match the existing style.
*   **Coverage**: every branch named in item 11 has a test. No percentage target, since the repo has none.
*   **Integration on reitti-dev** (manual, free):
    1.  Set `REITTI_URL=http://127.0.0.1:8082` and the dev `flight` token and id.
    2.  Using the recorded fixtures, which make no AeroAPI call, go through create (monkeypatched), push, commit and undo with `curl`.
    3.  Check in the Workbench, and with a read-only query on the dev Postgres, that phone points come back after undo.
*   **Live acceptance** (the first real flight):
    1.  On live Reitti (5.13.4), create the `flight` device in Settings → Devices and set the `.env` values.
    2.  After the next real flight, run Log, then Send.
    3.  Check the points in the Workbench.
    4.  Commit at least 60 s after the push.
    5.  Check the main timeline: phone taxi points on either side of the window, flight points inside it, and ocean gaps empty.

    This also settles the Overland-on-5.13.4 open question.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
