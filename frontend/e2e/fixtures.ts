import type { Page, Route } from "@playwright/test";

import type {
  ActiveJourneySnapshot,
  AlarmSettings,
  ArrivingTrain,
  CurrentJourneyResponse,
  Itinerary,
  OnboardTrain,
  SavedRoute,
  Station,
  SubwayLeg,
} from "../lib/types";

const line4 = [
  ["상계", 37.6609, 127.0731], ["노원", 37.6563, 127.0633], ["창동", 37.6531, 127.0475], ["쌍문", 37.6486, 127.0347],
  ["수유", 37.638, 127.0257], ["미아", 37.6266, 127.026], ["미아사거리", 37.6132, 127.0301], ["길음", 37.6035, 127.025],
  ["성신여대입구", 37.5927, 127.0163], ["한성대입구", 37.5884, 127.006], ["혜화", 37.5822, 127.0019],
  ["동대문", 37.5709, 127.0091], ["동대문역사문화공원", 37.5651, 127.0079],
] as const;

function leg(line_key: string | null, stops: readonly (readonly [string, number, number])[], section_time: number): SubwayLeg {
  return {
    route: line_key ?? "의정부경전철",
    line_key,
    mode: "SUBWAY",
    section_time,
    start_name: stops[0][0],
    end_name: stops.at(-1)![0],
    stations: stops.map(([name, lat, lon], index) => ({ index, name, lat, lon })),
    shape: stops.map(([, lat, lon]) => [lat, lon]),
    transfer_walk_shape: [],
    transfer_walk_time: 0,
  };
}

function route(legs: SubwayLeg[], total_time: number): Itinerary {
  return {
    total_time, transfer_count: legs.length - 1, total_walk_time: 120, fare: 1_400, is_reversed: false, summary: [], legs,
  };
}

/** 상계 to 동대문역사문화공원 on line 4. */
export const direct = route([leg("4호선", line4, 1_560)], 1_560);

/** 상계 to 선릉 with two transfers. */
export const commute = route([
  ...direct.legs,
  leg("2호선", [["동대문역사문화공원", 37.5651, 127.0079], ["신당", 37.5657, 127.0195], ["왕십리", 37.5612, 127.0371]], 420),
  leg("수인분당선", [["왕십리", 37.5612, 127.0371], ["서울숲", 37.5437, 127.0446], ["압구정로데오", 37.5274, 127.0405], ["선릉", 37.5045, 127.0489]], 720),
], 3_100);

/** A line with no live train data. */
export const uncovered = route([
  leg(null, [["회룡", 37.7249, 127.0469], ["범골", 37.7287, 127.0436], ["경전철의정부", 37.7372, 127.0433]], 360),
], 360);

/** A live line, then one that runs on a timetable. */
export const busan = route([
  leg("부산3호선", [["구포", 35.2053, 128.9974], ["강서구청", 35.2103, 128.9857], ["체육공원", 35.2107, 128.9745], ["대저", 35.2131, 128.9606]], 420),
  leg("부산김해경전철", [["대저", 35.2131, 128.9606], ["등구", 35.2036, 128.9586], ["덕두", 35.1845, 128.9552], ["공항", 35.1717, 128.9487]], 480),
], 960);

/** Long names side by side, the hardest case for the sign. */
export const longNames = route([
  leg("2호선", [
    ["국립중앙박물관이촌", 37.55, 127], ["디지털미디어시티", 37.56, 127.01], ["동대문역사문화공원", 37.565, 127.02],
    ["신내역경춘선환승", 37.57, 127.03], ["선릉", 37.58, 127.04],
  ], 900),
], 900);

export const saved = (name: string, itinerary: Itinerary, id = 1): SavedRoute => ({ id, name, itinerary });

type State = ActiveJourneySnapshot["state"];
const sent = { sent_points: 5, total_points: 5, remaining_points: 0, progress_percent: 100 };

const onLeg = <T extends { line_key: string | null }>(current: T) => ({
  ...current, covered: current.line_key !== null, timetable: current.line_key === "부산김해경전철",
});

export function journey(itinerary: Itinerary, state: State, change: Partial<ActiveJourneySnapshot> = {}): ActiveJourneySnapshot {
  const legs = itinerary.legs.map(({ start_name, end_name, ...rest }) => ({ ...rest, start: start_name, end: end_name }));
  return {
    journey_id: 42,
    state,
    leg_idx: 0,
    leg_count: legs.length,
    leg: onLeg(legs[0]),
    summary: [],
    train: null,
    approach: null,
    tracking_mode: null,
    history_estimated: false,
    ended_early: false,
    merged: false,
    point_count: 12,
    error: null,
    trip: { legs },
    transfer: state === "completed" ? sent : state === "pushing" ? { ...sent, progress_percent: 40 } : state === "push_failed" ? {
      ...sent, progress_percent: 60, reason: "network", message: "전송 중 네트워크 오류가 발생했어요.",
      detail: "upstream timed out", can_retry: true,
    } : null,
    ...change,
  } as ActiveJourneySnapshot;
}

/** The same journey, waiting at the start of leg `leg_idx`. */
export function waitingAtLeg(itinerary: Itinerary, leg_idx: number): ActiveJourneySnapshot {
  const trip = journey(itinerary, "awaiting_board");
  return { ...trip, leg_idx, leg: onLeg(trip.trip.legs[leg_idx]) } as ActiveJourneySnapshot;
}

/** Riding, with the train just past stop `at`. */
export function riding(itinerary: Itinerary, at: number): ActiveJourneySnapshot {
  const { lat, lon, name } = itinerary.legs[0].stations[at];
  return journey(itinerary, "on_train", {
    tracking_mode: "realtime",
    train: { train_no: "4102", station_name: name, station_index: at, status: "departed", lat, lon, updated_at: 0 },
  });
}

const coming = (train_no: string, terminus: string, stations_away: number, status: ArrivingTrain["status"]): ArrivingTrain => ({
  train_no, terminus, stations_away, status, line_name: "4호선", direction_label: "", eta_seconds: 0, arrival_msg: "",
  stations_away_estimated: false, matches_direction: true, is_express: false,
});
const ahead = (train_no: string, terminus: string, station_index: number, status: OnboardTrain["status"]): OnboardTrain => ({
  train_no, terminus, station_index, status, line_name: "4호선", direction_label: "", station_name: line4[station_index][0],
  observed_at: 0, matches_direction: true, is_express: false,
});

/** Boarded, with the train `stops_away` from the first stop. */
export function onItsWay(stops_away: number, status: ArrivingTrain["status"]): ActiveJourneySnapshot {
  return journey(direct, "on_train", { tracking_mode: "realtime", approach: { stops_away, status, before } });
}

export const trains = {
  coming: [coming("4101", "오이도", 0, "approaching"), coming("4102", "사당", 2, "arrived")],
  ahead: [ahead("4103", "사당", 2, "departed"), ahead("4104", "오이도", 6, "arrived")],
};
const before = [
  { name: "오남", lat: 37.7056, lon: 127.193 },
  { name: "별내별가람", lat: 37.6681, lon: 127.1166 },
  { name: "불암산", lat: 37.6701, lon: 127.0792 },
];

const station = (station_id: string, name: string, line: string): Station => ({ station_id, name, line, lat: 0, lon: 0 });
export const stations = {
  sanggye: station("0410", "상계", "4호선"),
  wangsimni: station("0208", "왕십리", "2호선"),
  seolleung: station("0220", "선릉", "2호선"),
};

export interface MockApi {
  current: CurrentJourneyResponse;
  saved: SavedRoute[];
  results: Itinerary[];
  alarm: AlarmSettings;
  /** Status of the map style request. */
  mapStatus: number;
  sent: Array<{ call: string; body: unknown }>;
  outside: string[];
}

export function mockApi(change: Partial<MockApi> = {}): MockApi {
  return {
    current: { state: "idle" },
    saved: [saved("출근", direct)],
    results: [commute, direct],
    alarm: { stops_before: 1, include_transfers: true },
    mapStatus: 200,
    sent: [],
    outside: [],
    ...change,
  };
}

const MAP_STYLE = { version: 8, sources: {}, layers: [{ id: "background", type: "background" }] };

/** Plays the server and the map host. Any other outside request is blocked and reported. */
export async function serve(page: Page, api: MockApi) {
  const reply = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.route((url) => url.hostname !== "127.0.0.1", (route) => {
    const url = route.request().url();
    if (url.startsWith("https://tiles.openfreemap.org/")) {
      return reply(route, MAP_STYLE, api.mapStatus);
    }
    if (/^(blob|data):/.test(url)) {
      return route.continue();
    }
    api.outside.push(url);
    return route.abort();
  });

  await page.route("**/api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const call = `${request.method()} ${url.pathname.slice("/api".length)}`;
    const body = request.postDataJSON();
    if (request.method() !== "GET") {
      api.sent.push({ call, body });
    }
    const ok = (next?: CurrentJourneyResponse) => {
      api.current = next ?? api.current;
      return reply(route, { ok: true });
    };
    const trip = () => (api.current as ActiveJourneySnapshot);
    const change = (state: State, more: Partial<ActiveJourneySnapshot> = {}) =>
      ({ ...trip(), ...pick(state), ...more, state }) as ActiveJourneySnapshot;

    switch (call) {
      case "GET /journeys/current": return reply(route, api.current);
      case "GET /saved-routes": return reply(route, api.saved);
      case "POST /saved-routes": {
        const added = saved(body.name, body.itinerary, api.saved.length + 1);
        api.saved.push(added);
        return reply(route, added);
      }
      case "GET /settings/alarm": return reply(route, api.alarm);
      case "PUT /settings/alarm": return reply(route, (api.alarm = body));
      case "GET /notifications/config": return reply(route, { enabled: false, public_key: null });
      case "GET /routes/history":
        return reply(route, { most_used: [], recent: [{ start: stations.sanggye, end: stations.seolleung }] });
      case "GET /stations/search":
        return reply(route, Object.values(stations).filter((found) => found.name.startsWith(url.searchParams.get("q")!)));
      case "POST /routes": return reply(route, api.results);
      case "POST /journeys":
        api.current = journey(body.itinerary, "awaiting_board");
        return reply(route, { journey_id: 42, state: "awaiting_board" });
      case "GET /journeys/current/arrivals":
        return reply(route, { covered: true, trains: trains.coming, already_onboard: trains.ahead, before });
      case "POST /journeys/current/board":
        return ok(body.train_no
          ? change("on_train", { tracking_mode: "realtime", train: riding(direct, 0).train })
          : change("on_train", { tracking_mode: "timer" }));
      case "POST /journeys/current/alight":
      case "POST /journeys/current/retry-push": return ok(change("completed", { train: null }));
      case "POST /journeys/current/commit-timeline": return ok(change("completed", { merged: true }));
      case "POST /journeys/current/dismiss": return ok({ state: "idle" });
      default: return reply(route, { detail: `Unhandled mocked endpoint: ${call}` }, 500);
    }
  });
}

/** The delivery part of a journey in `state`. */
function pick(state: State): Pick<ActiveJourneySnapshot, "transfer"> {
  return { transfer: journey(direct, state).transfer };
}
