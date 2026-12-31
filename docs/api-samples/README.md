# API response samples

Live responses captured 2026-07-09, pretty-printed JSON. API keys not included.

| File | API | Request |
|---|---|---|
| `tmap-transit-routes.json` | Tmap Transit `POST /transit/routes` | 강남(127.028104, 37.496837) → 서울역(126.97296, 37.55569), count=3. Subway legs carry `passStopList.stations` (ordered stations w/ coords) and `passShape.linestring` ("lon,lat lon,lat …" track geometry). |
| `seoul-realtime-position.json` | Seoul `realtimePosition/0/200/3호선` | All trains on line 3. Key fields: `trainNo`, `statnNm`, `trainSttus` (0 진입 / 1 도착 / 2 출발 / 3 전역출발), `updnLine`, `statnTnm` (terminus). |
| `seoul-realtime-arrival.json` | Seoul `realtimeStationArrival/0/30/선릉` | Trains approaching 선릉, all lines. Key fields: `subwayId` (line code), `btrainNo` (matches position `trainNo`), `barvlDt` (ETA sec), `trainLineNm` ("종착행 - 방면"), `bstatnNm` (terminus), `arvlMsg2`. |

## Busan

Captured 2026-12-31. API keys not included.

| File | API | Request |
|---|---|---|
| `tmap-busan-routes.json` | Tmap Transit `POST /transit/routes` | 공항(128.9487, 35.1717) → 수영(129.1148, 35.1655). Routes are named `부산3호선`, `부산김해경전철`; same shape as Seoul. |
| `subway-busan-lines.json` | Self-hosted feed `GET /subway/busan?lineId=` | One answer per line, keyed by lineId. `1` to `4` are live and can carry status `???`; `101` 동해선 and `102` 부산김해경전철 have `isTimeTable: true`, and `102` has no status. |

## FlightAware AeroAPI (`aeroapi/`)

Captured 2026-12-15 on the Personal tier, pretty-printed JSON. API key not included.

| File | API | Request |
|---|---|---|
| `aeroapi/flights_KE17_iata.json` | AeroAPI `GET /flights/KE17` | IATA ident passed as-is; resolves to `KAL17` (ICN→LAX). 14 flights back to 2026-12-03, each with `actual_out/off/on/in`, `codeshares_iata`. |
| `aeroapi/flights_KE703_iata.json` | AeroAPI `GET /flights/KE703` | Short-haul ICN→NRT, same shape. |
| `aeroapi/flights_DL7835_codeshare.json` | AeroAPI `GET /flights/DL7835` | Delta codeshare number; returns the operating `KAL17` flights. |
| `aeroapi/track_KAL17_2026-12-14.json` | AeroAPI `GET /flights/{fa_flight_id}/track` | Trans-Pacific track: 461 positions (A 414, O 36, Z 10, X 1), takeoff→touchdown only, longest gap 90 min over the Pacific. |
| `aeroapi/track_KAL703_2026-12-14.json` | AeroAPI `GET /flights/{fa_flight_id}/track` | Short-haul track: 240 positions, all ADS-B (A), 30 s spacing, takeoff→touchdown only. |
