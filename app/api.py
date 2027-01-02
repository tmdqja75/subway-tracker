"""REST API consumed by the mobile frontend."""

import logging
import time
from datetime import date as Date
from datetime import time as Time
from urllib.parse import urlsplit

from fastapi import APIRouter, FastAPI, HTTPException, Query, Request, WebSocket
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from .models import (
    AlarmSettings,
    Itinerary,
    OkResponse,
    RouteHistoryItem,
    RouteHistoryResponse,
    SavedRoute,
    SavedRouteName,
    WebPushConfigResponse,
    WebPushSubscriptionDeleteRequest,
    WebPushSubscriptionRequest,
    WebPushSubscriptionStatusResponse,
)
from . import flights
from .reitti import ReittiError
from .stations import normalize_name
from .subway_feed import (
    SubwayApiError,
    approach_window,
    arrivals_from_snapshot,
    boarding_context_from_snapshot,
    onboard_candidates_from_snapshot,
)
from .tmap import TmapError, TmapNoRouteError, join_itineraries, reverse_itinerary, search_routes_with_raw_response

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api")


class ViaStop(BaseModel):
    name: str
    station_id: str | None = None


class RouteSearchRequest(BaseModel):
    start: str
    end: str
    # station_id from the autocomplete pick: pins the exact line's coordinates
    start_id: str | None = None
    end_id: str | None = None
    # ordered 경유역; Tmap has no waypoints, so each hop is its own search
    vias: list[ViaStop] = []


MAX_VIAS = 3
BUS_MODES = {"BUS", "EXPRESSBUS"}
MAX_JOINED_ROUTES = 10


class StartJourneyRequest(BaseModel):
    itinerary: Itinerary


class CreateSavedRouteRequest(BaseModel):
    name: SavedRouteName
    itinerary: Itinerary


class RenameSavedRouteRequest(BaseModel):
    name: SavedRouteName


class ReorderSavedRoutesRequest(BaseModel):
    ids: list[int]


class CreateFlightRequest(BaseModel):
    number: str
    date: Date  # origin-local departure date
    time: Time | None = None  # origin-local scheduled departure, only to pick between same-day flights


class ChooseFlightRequest(BaseModel):
    fa_flight_id: str


class BoardRequest(BaseModel):
    train_no: str | None = None  # None: board on an uncovered line (timer mode)
    retroactive: bool = False


def _route_cache_key(start, end) -> tuple[str, str, str, str]:
    return (normalize_name(start.name), start.line, normalize_name(end.name), end.line)


def _resolve_station(registry, name: str, station_id: str | None):
    station = registry.get(station_id) if station_id else None
    if not station and registry.needs_choice(name):
        raise HTTPException(400, f"{name}은(는) 여러 곳에 있어요. 목록에서 골라 주세요.")
    station = station or registry.find(name)
    if not station:
        raise HTTPException(404, f"역을 찾지 못했어요: {name}")
    return station


def _without_bus(itineraries: list[Itinerary]) -> list[Itinerary]:
    # the rider UI doesn't offer bus routes; filter before via joins so the
    # fastest-10 slots go to routes the rider can actually pick
    return [it for it in itineraries if not any(leg.mode in BUS_MODES for leg in it.legs)]


async def _search_segment(db, settings, start, end) -> list[Itinerary]:
    """Cached Tmap search for one start→end hop, bus itineraries dropped.

    The cache keeps Tmap's full answer; filtering happens on read.
    """
    cache_key = _route_cache_key(start, end)
    itineraries = db.get_cached_route_options(*cache_key)
    if itineraries is not None:
        log.debug(
            "route cache hit start=%s/%s end=%s/%s",
            cache_key[0], cache_key[1], cache_key[2], cache_key[3],
        )
        db.touch_cached_route_options(*cache_key)
    else:
        log.info("Tmap poll start=%s end=%s", start.name, end.name)
        try:
            route_search = await search_routes_with_raw_response(
                settings.tmap_app_key, start.lon, start.lat, end.lon, end.lat
            )
        except TmapNoRouteError:
            route_search = None
        except TmapError as e:
            raise HTTPException(502, str(e))
        itineraries = route_search.itineraries if route_search else []
        if itineraries:
            db.cache_route_options(
                *cache_key,
                itineraries,
                raw_tmap_response=route_search.raw_response_json,
            )
    rail = _without_bus(itineraries)
    if not rail:
        raise HTTPException(404, f"{start.name} → {end.name} 구간 경로를 찾지 못했어요.")
    return rail


def _trip(itinerary: Itinerary) -> tuple:
    """What makes two itineraries the same trip to a rider: lines and stations."""
    return tuple((leg.route, leg.start_name, leg.end_name) for leg in itinerary.legs)


def _join_segments(segments: list[list[Itinerary]]) -> list[Itinerary]:
    # ponytail: full cross product per fold is ≤10×10; trimming after each
    # fold keeps 3 vias at 300 joins instead of 10^4.
    itineraries = segments[0]
    for segment in segments[1:]:
        joined = sorted(
            (join_itineraries(a, b) for a in itineraries for b in segment),
            key=lambda it: it.total_time,
        )
        distinct: dict[tuple, Itinerary] = {}
        for it in joined:  # fastest first, so setdefault keeps the fastest
            distinct.setdefault(_trip(it), it)
        itineraries = list(distinct.values())[:MAX_JOINED_ROUTES]
    return itineraries


# The picker refreshes every 15 s; the server's own platform polling usually
# leaves a snapshot this fresh, so most refreshes cost no feed request.
ARRIVALS_SNAPSHOT_MAX_AGE = 10


async def _leg_snapshot(manager, max_age: float):
    """The active leg's line snapshot via the journey manager (one shared fetch path)."""
    try:
        return await manager.leg_snapshot(max_age=max_age)
    except SubwayApiError as e:
        raise HTTPException(502, str(e))
    except ValueError as e:
        raise HTTPException(409, str(e))


@router.get("/stations/search")
async def station_search(request: Request, q: str):
    registry = request.app.state.stations
    return [s.model_dump() for s in registry.search(q, limit=30)]


@router.post("/routes")
async def routes(request: Request, body: RouteSearchRequest):
    registry = request.app.state.stations
    settings = request.app.state.settings
    db = request.app.state.manager.db
    vias = [via for via in body.vias if via.name.strip()]
    if len(vias) > MAX_VIAS:
        raise HTTPException(400, f"경유역은 최대 {MAX_VIAS}개까지 추가할 수 있어요.")
    stops = [
        _resolve_station(registry, body.start, body.start_id),
        *(_resolve_station(registry, via.name.strip(), via.station_id) for via in vias),
        _resolve_station(registry, body.end, body.end_id),
    ]
    hops = list(zip(stops, stops[1:]))
    for a, b in hops:
        if normalize_name(a.name) == normalize_name(b.name):
            raise HTTPException(400, f"같은 역이 연달아 있어요: {a.name}")

    if vias:
        # sequential on purpose: Tmap answers concurrent bursts with HTTP 429
        segments = [await _search_segment(db, settings, a, b) for a, b in hops]
        return [it.model_dump() for it in _join_segments(segments)]

    start, end = stops
    itineraries = await _search_segment(db, settings, start, end)

    # A same-route-opposite-direction cache hit adds options, never replaces
    # the itineraries above; a trip already listed there isn't repeated.
    reverse_key = _route_cache_key(end, start)
    reverse_cached = db.get_cached_route_options(*reverse_key)
    if reverse_cached is not None:
        log.debug(
            "route cache hit (reversed, appended) start=%s/%s end=%s/%s",
            reverse_key[0], reverse_key[1], reverse_key[2], reverse_key[3],
        )
        db.touch_cached_route_options(*reverse_key)
        listed = {_trip(it) for it in itineraries}
        flipped = (reverse_itinerary(it) for it in _without_bus(reverse_cached))
        itineraries = [*itineraries, *(it for it in flipped if _trip(it) not in listed)]

    return [it.model_dump() for it in itineraries]


@router.get("/routes/history", response_model=RouteHistoryResponse)
async def route_history(request: Request):
    registry = request.app.state.stations
    most_used, recent = request.app.state.manager.db.route_history()

    def resolve(routes: list[tuple[str, str, str, str]]) -> list[RouteHistoryItem]:
        items = []
        for start_name, start_line, end_name, end_line in routes:
            start = registry.find(start_name, start_line)
            end = registry.find(end_name, end_line)
            if start is not None and end is not None:
                items.append(RouteHistoryItem(start=start, end=end))
            if len(items) == 5:
                break
        return items

    return RouteHistoryResponse(most_used=resolve(most_used), recent=resolve(recent))


@router.get("/saved-routes", response_model=list[SavedRoute])
async def list_saved_routes(request: Request):
    return request.app.state.manager.db.list_saved_routes()


@router.post("/saved-routes", response_model=SavedRoute)
async def add_saved_route(request: Request, body: CreateSavedRouteRequest):
    return request.app.state.manager.db.add_saved_route(body.name, body.itinerary)


@router.put("/saved-routes/order", response_model=list[SavedRoute])
async def reorder_saved_routes(request: Request, body: ReorderSavedRoutesRequest):
    db = request.app.state.manager.db
    if not db.reorder_saved_routes(body.ids):
        raise HTTPException(409, "saved routes changed; reload the list")
    return db.list_saved_routes()


@router.patch("/saved-routes/{route_id}", response_model=SavedRoute)
async def rename_saved_route(request: Request, route_id: int, body: RenameSavedRouteRequest):
    db = request.app.state.manager.db
    if db.get_saved_route(route_id) is None:
        raise HTTPException(404, "saved route not found")
    db.rename_saved_route(route_id, body.name)
    return db.get_saved_route(route_id)


@router.delete("/saved-routes/{route_id}", response_model=OkResponse)
async def delete_saved_route(request: Request, route_id: int):
    if not request.app.state.manager.db.delete_saved_route(route_id):
        raise HTTPException(404, "saved route not found")
    return OkResponse(ok=True)


@router.get("/settings/alarm", response_model=AlarmSettings)
async def alarm_settings(request: Request):
    return request.app.state.manager.db.get_alarm_settings()


@router.put("/settings/alarm", response_model=AlarmSettings)
async def save_alarm_settings(request: Request, body: AlarmSettings):
    request.app.state.manager.db.set_alarm_settings(body)
    return body


@router.get("/notifications/config", response_model=WebPushConfigResponse)
async def notification_config(request: Request):
    settings = request.app.state.settings
    if not settings.web_push_enabled:
        return WebPushConfigResponse(enabled=False, public_key=None)
    return WebPushConfigResponse(enabled=True, public_key=settings.web_push_vapid_public_key)


@router.get("/notifications/subscription", response_model=WebPushSubscriptionStatusResponse)
async def notification_subscription_status(request: Request):
    settings = request.app.state.settings
    return WebPushSubscriptionStatusResponse(
        enabled=settings.web_push_enabled and request.app.state.manager.db.has_push_subscriptions()
    )


@router.post("/notifications/subscription", response_model=WebPushSubscriptionStatusResponse)
async def register_notification_subscription(request: Request, body: WebPushSubscriptionRequest):
    if not request.app.state.settings.web_push_enabled:
        raise HTTPException(409, "web push is disabled")
    request.app.state.manager.db.upsert_push_subscription(
        body.endpoint, body.keys.p256dh, body.keys.auth
    )
    return WebPushSubscriptionStatusResponse(enabled=True)


@router.delete("/notifications/subscription", response_model=OkResponse)
async def delete_notification_subscription(
    request: Request, body: WebPushSubscriptionDeleteRequest
):
    request.app.state.manager.db.delete_push_subscription(body.endpoint)
    return OkResponse(ok=True)


@router.post("/journeys")
async def start_journey(request: Request, body: StartJourneyRequest):
    manager = request.app.state.manager
    j = await manager.start_journey(body.itinerary)
    return {"journey_id": j.id, "state": j.state}


def _current_journey(app: FastAPI) -> dict:
    snap = app.state.manager.snapshot()
    if not snap:
        return {"state": "idle"}
    if approach := snap.get("approach"):
        leg = snap["leg"]
        approach["before"] = _earlier_stops(app, approach["before"], leg["start"], leg["line_key"])
    return snap


@router.get("/journeys/current")
async def current_journey(request: Request):
    return _current_journey(request.app)


@router.websocket("/journeys/current/socket")
async def current_journey_socket(socket: WebSocket):
    """The same answer once, for a browser whose HTTP/2 connection has died.

    A WebSocket always gets a new connection. Any website can open one, so
    only the app's own pages are answered.
    """
    if urlsplit(socket.headers.get("origin", "")).netloc != socket.headers.get("host"):
        await socket.close(1008)
        return
    await socket.accept()
    await socket.send_json(_current_journey(socket.app))
    await socket.close()


def _earlier_stops(app: FastAPI, names: list[str], boarding: str, line_key: str) -> list[dict]:
    """The stops before boarding, each with its place and the track to the next one."""
    stops = []
    for name, following in zip(names, [*names[1:], boarding]):
        station = app.state.stations.find(name, line_key)
        stops.append({
            "name": name,
            "lat": station.lat if station else None,
            "lon": station.lon if station else None,
            "track": app.state.manager.track_between(line_key, name, following),
        })
    return stops


@router.get("/journeys/current/arrivals")
async def arrivals(request: Request):
    """Every train the rider could take on the current leg, and the stops before boarding."""
    manager = request.app.state.manager
    j = manager.active
    if not j:
        raise HTTPException(404, "no active journey")
    leg = j.leg
    if not leg.line_key:
        return {"covered": False, "trains": [], "already_onboard": [], "before": []}
    log.info("subway api poll line=%s station=%s", leg.line_key, leg.start_name)
    # one snapshot serves all three lists
    snapshot = await _leg_snapshot(manager, ARRIVALS_SNAPSHOT_MAX_AGE)
    trains = arrivals_from_snapshot(snapshot, leg)
    farthest = max((train.stations_away or 0 for train in trains), default=0)
    before = boarding_context_from_snapshot(snapshot, leg, approach_window(farthest))
    return {
        "covered": True,
        "trains": [train.model_dump() for train in trains],
        "already_onboard": [
            train.model_dump()
            for train in onboard_candidates_from_snapshot(snapshot, leg, now=time.time())
        ],
        "before": _earlier_stops(request.app, before, leg.start_name, leg.line_key),
    }


@router.post("/journeys/current/board")
async def board(request: Request, body: BoardRequest):
    manager = request.app.state.manager
    j = manager.active
    if body.retroactive:
        if not body.train_no:
            raise HTTPException(409, "retroactive board requires an onboard train")
        if not j or not j.leg.line_key:
            raise HTTPException(409, "retroactive boarding is unavailable for this leg")
        snapshot = await _leg_snapshot(manager, 0)
        candidates = onboard_candidates_from_snapshot(snapshot, j.leg, now=time.time())
        candidate = next((c for c in candidates if c.train_no == body.train_no), None)
        if candidate is None:
            raise HTTPException(409, "selected train is no longer travelling this leg")
        try:
            await manager.begin_realtime_tracking_from_onboard(candidate)
        except ValueError as e:
            raise HTTPException(409, str(e))
        return {"ok": True}
    if body.train_no and j and j.leg.line_key:
        trains = arrivals_from_snapshot(await _leg_snapshot(manager, 0), j.leg)
        if body.train_no not in {train.train_no for train in trains}:
            raise HTTPException(409, "selected train is no longer approaching this platform")
    try:
        await manager.board(body.train_no)
    except ValueError as e:
        raise HTTPException(409, str(e))
    return {"ok": True}


@router.post("/journeys/current/alight")
async def alight(request: Request):
    try:
        await request.app.state.manager.alight()
    except ValueError as e:
        raise HTTPException(409, str(e))
    return {"ok": True}


@router.post("/journeys/current/missed")
async def missed(request: Request):
    try:
        await request.app.state.manager.missed_train()
    except ValueError as e:
        raise HTTPException(409, str(e))
    return {"ok": True}


@router.post("/journeys/current/stop")
async def stop(request: Request):
    try:
        await request.app.state.manager.stop_and_send()
    except ValueError as e:
        raise HTTPException(409, str(e))
    return {"ok": True}


@router.post("/journeys/current/cancel")
async def cancel(request: Request):
    try:
        await request.app.state.manager.cancel()
    except ValueError as e:
        raise HTTPException(409, str(e))
    return {"ok": True}


@router.post("/journeys/current/retry-push")
async def retry_push(request: Request):
    try:
        await request.app.state.manager.retry_push()
    except ValueError as e:
        raise HTTPException(409, str(e))
    return {"ok": True}


@router.post("/journeys/current/commit-timeline")
async def commit_timeline(request: Request):
    try:
        await request.app.state.manager.commit_to_timeline()
    except ValueError as e:
        raise HTTPException(409, str(e))
    except ReittiError as e:
        raise HTTPException(502, str(e))
    return {"ok": True}


@router.post("/journeys/current/dismiss", response_model=OkResponse)
async def dismiss(request: Request):
    try:
        request.app.state.manager.dismiss()
    except ValueError as e:
        raise HTTPException(409, str(e))
    return OkResponse(ok=True)


@router.post("/debug/journeys/{journey_id}/retry-push")
async def retry_debug_journey_push(request: Request, journey_id: int):
    """Resend retained points for an eligible terminal debug-history journey."""
    try:
        await request.app.state.manager.retry_debug_push(journey_id)
    except ValueError as e:
        raise HTTPException(409, str(e))
    return {"ok": True}


@router.get("/journeys/current/points")
async def points(request: Request):
    manager = request.app.state.manager
    if not manager.active:
        raise HTTPException(404, "no active journey")
    return [p.model_dump() for p in manager.db.get_points(manager.active.id)]


@router.get("/debug/locations")
async def debug_locations(request: Request, limit: int = Query(20, ge=1, le=100)):
    """Recent journeys with route geometry and logged points for map debugging."""
    manager = request.app.state.manager
    return {"journeys": manager.db.list_debug_journeys(limit)}


def _flights_ready(request: Request):
    settings = request.app.state.settings
    if not getattr(settings, "flights_enabled", False):
        raise HTTPException(503, {"reason": "disabled", "message": "flight logging is not configured"})
    return settings, request.app.state.manager.db


async def _flight_call(coro):
    try:
        return await coro
    except flights.FlightError as e:
        raise HTTPException(e.status, {"reason": e.reason, "message": e.message})


@router.post("/flights")
async def create_flight(request: Request, body: CreateFlightRequest):
    settings, db = _flights_ready(request)
    return await _flight_call(flights.create(db, settings, body.number, body.date, body.time))


@router.get("/flights")
async def list_flights(request: Request):
    _, db = _flights_ready(request)
    return flights.list_recent(db)


@router.get("/flights/{flight_id}")
async def get_flight(request: Request, flight_id: int):
    _, db = _flights_ready(request)
    try:
        return flights.get(db, flight_id)
    except flights.FlightError as e:
        raise HTTPException(e.status, {"reason": e.reason, "message": e.message})


@router.get("/flights/{flight_id}/map", response_class=HTMLResponse)
async def flight_map(request: Request, flight_id: int):
    _, db = _flights_ready(request)
    try:
        return flights.map_html(db, flight_id)
    except flights.FlightError as e:
        raise HTTPException(e.status, {"reason": e.reason, "message": e.message})


@router.post("/flights/{flight_id}/choose")
async def choose_flight(request: Request, flight_id: int, body: ChooseFlightRequest):
    settings, db = _flights_ready(request)
    return await _flight_call(flights.choose(db, settings, flight_id, body.fa_flight_id))


@router.post("/flights/{flight_id}/push")
async def push_flight(request: Request, flight_id: int):
    settings, db = _flights_ready(request)
    return await _flight_call(flights.push(db, settings, flight_id))


@router.post("/flights/{flight_id}/commit")
async def commit_flight(request: Request, flight_id: int):
    settings, db = _flights_ready(request)
    return await _flight_call(flights.commit(db, settings, flight_id))


@router.post("/flights/{flight_id}/undo")
async def undo_flight(request: Request, flight_id: int):
    settings, db = _flights_ready(request)
    return await _flight_call(flights.undo(db, settings, flight_id))


@router.delete("/flights/{flight_id}")
async def delete_flight(request: Request, flight_id: int):
    _, db = _flights_ready(request)
    try:
        return flights.delete(db, flight_id)
    except flights.FlightError as e:
        raise HTTPException(e.status, {"reason": e.reason, "message": e.message})
