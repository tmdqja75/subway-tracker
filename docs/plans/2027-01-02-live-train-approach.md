# Live Train Approach: Plan

Spec: `docs/2027-01-02-live-train-approach-specs.md`. Branch: `feat/live-train-approach`.

- [x] **1. Feed.** `subway_feed.approach_from_snapshot(snapshot, leg, train_no)`;
      `locate_train` returns it on `LegTrainStatus.approach`. Tests: normal line,
      express, Line 2 loop, train that has left, unknown train.
- [x] **2. Journey.** `ActiveJourney.approach`, filled by `board()` and
      `_realtime_update`, kept while the feed is silent, cleared by the timer
      fallback and every new leg. Tests: each of those, plus recorded points
      staying the same with and without it.
- [x] **3. API.** Add coordinates and track to `approach.before` in the HTTP and
      socket answers.
- [x] **4. Scene.** `approach` type, `placeApproach`, shared track-before-boarding
      builder, `rideScene` for a train on its way. Tests for every row of the
      spec's table.
- [x] **5. Map.** `stops[].pulse`, `camera.step`, return button in the waiting
      view. Tests: no repaint from a pulse, refit per step, no refit after a drag.
- [x] **6. Station list.** Pulse the current stop in train selection only.
- [x] **7. Check.** pytest, Vitest, typecheck, Playwright with a train on its way,
      screenshots, then a real train against `reitti-dev`. A Line 2 train was
      followed from three stops away through boarding to 강남. Sending to
      `reitti-dev` was not covered: the old test token was refused (401).
- [x] **8. Docs.** `README.md`, `AGENTS.md`.
