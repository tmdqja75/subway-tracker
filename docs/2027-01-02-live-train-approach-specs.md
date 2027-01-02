# Pulsing Station and Live Train Approach

*   **Status:** Approved
*   **Date:** 2027-01-02
*   **Plan:** `docs/plans/2027-01-02-live-train-approach.md`

## The problem

*   While choosing a train, nothing makes the rider's own station stand out.
*   After **이 열차 타기**, the map shows the train standing at the rider's station
    until it really gets there. The feed does report where it is, but
    `JourneyManager._realtime_update` replaces that with the boarding station's
    coordinates (`status: "before_leg"`).

## Decisions

*   The station pulses on the map and in the open station list while choosing a
    train. On the map it keeps pulsing after boarding until the train arrives.
*   While the train is on its way, the camera frames the train and the station,
    and closes in at each stop. Once the train arrives, the close-up follow view
    takes over.

## Data

`GET /api/journeys/current` (and its socket) gains `approach`, null unless a
realtime leg's train has yet to leave the boarding station:

```json
{"stops_away": 2, "status": "arrived", "before": [{"name": "…", "lat": 0, "lon": 0, "track": []}]}
```

*   `status` and `before` mean the same as in `GET /api/journeys/current/arrivals`.
*   It is derived from the snapshot the tracker already fetches, by the same
    function that lists trains to choose. No extra feed request.
*   `board()` fills it from the snapshot that confirmed the train, so the first
    answer after boarding already has a place for it.
*   `train`, recorded points, alarms and timer fallback do not use it.

The feed only says which stop a train is near and whether it is approaching,
stopped or departed. Places between stops are estimates, as in train selection.

## Map

*   The train is placed by the code train selection uses, so it does not move
    when boarded.
*   `stops[].pulse` draws a ring in HTML over the map, animated by CSS. The
    engine's frame loop still stops when nothing moves. Reduce Motion shows a
    still ring.
*   `camera.step` on a `fit` camera refits when it changes, unless the rider has
    moved the map. The return button then appears, as in the follow view.

## When the position is unknown

| Case | Map |
|---|---|
| Realtime, train not located yet | no train, station and next stops in view |
| Feed silent for under 90 s | train stays at its last position |
| Feed silent for 90 s | timetable estimate, as before |
| Line without live data, or no train picked | as before |

## Out of scope

Changing polling, recorded data, or the ride panel's text.
