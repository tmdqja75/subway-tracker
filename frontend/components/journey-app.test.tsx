import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addSavedRoute, getAlarmSettings, getCurrentArrivals, getCurrentJourney, getRouteHistory, getSavedRoutes,
  retryCurrentJourneyPush, searchRoutes, searchStations, startJourney,
} from "../lib/api";
import type { CurrentJourneyResponse } from "../lib/types";
import {
  activeJourneySnapshot, arrivalsResponse, idleJourneySnapshot, pushFailedJourneySnapshot, savedRoute,
} from "../test/fixtures";
import { JourneyApp } from "./journey-app";
import type { MapStageProps } from "./map/map-stage";

const map = vi.hoisted(() => ({ mounts: 0, unmounts: 0, props: null as unknown as MapStageProps }));
vi.mock("./map/map-stage", () => ({
  MapStage: (props: MapStageProps) => {
    map.props = props;
    useEffect(() => {
      map.mounts += 1;
      return () => { map.unmounts += 1; };
    }, []);
    return null;
  },
}));
vi.mock("../lib/api", async (original) => ({
  ...await original<typeof import("../lib/api")>(),
  addSavedRoute: vi.fn(), getAlarmSettings: vi.fn(), getCurrentArrivals: vi.fn(), getCurrentJourney: vi.fn(),
  getRouteHistory: vi.fn(), getSavedRoutes: vi.fn(), retryCurrentJourneyPush: vi.fn(), searchRoutes: vi.fn(),
  searchStations: vi.fn(), startJourney: vi.fn(),
}));

const progress = { sent_points: 5, total_points: 5, remaining_points: 0, progress_percent: 100 };
const awaiting = { ...activeJourneySnapshot, state: "awaiting_board", train: null, tracking_mode: null } as CurrentJourneyResponse;
const riding = activeJourneySnapshot as CurrentJourneyResponse;
const pushing = { ...activeJourneySnapshot, state: "pushing", transfer: progress } as CurrentJourneyResponse;
const completed = { ...activeJourneySnapshot, state: "completed", transfer: progress } as CurrentJourneyResponse;
const failed = pushFailedJourneySnapshot as CurrentJourneyResponse;

const answer = (snapshot: CurrentJourneyResponse) => vi.mocked(getCurrentJourney).mockResolvedValue(snapshot);
const settle = () => act(async () => {});
/** Browser history moves on a timer. */
const settleHistory = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
async function open(snapshot: CurrentJourneyResponse) {
  answer(snapshot);
  const view = render(<JourneyApp />);
  await settle();
  return view;
}
/** What unlocking the phone does. */
async function refresh(snapshot: CurrentJourneyResponse) {
  answer(snapshot);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tap = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
const region = (name: string) => screen.queryByRole("region", { name });
async function search() {
  fireEvent.change(screen.getByRole("combobox", { name: "출발역" }), { target: { value: "강남" } });
  fireEvent.change(screen.getByRole("combobox", { name: "도착역" }), { target: { value: "잠실" } });
  await tap("경로 찾기");
}

beforeEach(() => {
  vi.resetAllMocks();
  map.mounts = map.unmounts = 0;
  history.replaceState(null, "", "/");
  vi.mocked(getSavedRoutes).mockResolvedValue([savedRoute]);
  vi.mocked(getCurrentArrivals).mockResolvedValue(arrivalsResponse);
  vi.mocked(getAlarmSettings).mockResolvedValue({ stops_before: 1, include_transfers: true });
  vi.mocked(getRouteHistory).mockResolvedValue({ most_used: [], recent: [] });
  vi.mocked(searchStations).mockResolvedValue([]);
  vi.mocked(searchRoutes).mockResolvedValue([savedRoute.itinerary]);
  vi.mocked(startJourney).mockResolvedValue({ journey_id: 1, state: "awaiting_board" });
  vi.mocked(addSavedRoute).mockResolvedValue({ ...savedRoute, id: 8, name: "퇴근" });
  vi.mocked(retryCurrentJourneyPush).mockResolvedValue({ ok: true });
});

describe("the screen for each state", () => {
  it.each([
    ["idle", idleJourneySnapshot, "저장한 경로", /^home:7/],
    ["awaiting_board", awaiting, "열차 고르기", /^pick:/],
    ["on_train", riding, "타고 가는 중", /^ride:/],
    ["pushing", pushing, "여정 마침", /^finished:/],
    ["completed", completed, "여정 마침", /^finished:/],
    ["push_failed", failed, "여정 마침", /^finished:/],
  ] as const)("%s", async (_, snapshot, name, key) => {
    await open(snapshot);
    expect(region(name)).toBeInTheDocument();
    expect(screen.getAllByRole("region")).toHaveLength(1);
    expect(map.props.scene.key).toMatch(key);
    expect(button("설정")).toBeInTheDocument();
  });

  it("keeps one map through every state and view", async () => {
    await open(idleJourneySnapshot);
    for (const snapshot of [awaiting, riding, pushing, completed, idleJourneySnapshot]) {
      await refresh(snapshot);
    }
    await tap("설정");
    await tap("경로 추가");
    expect([map.mounts, map.unmounts]).toEqual([1, 0]);
  });

  it("passes a tap on a map train to the train list", async () => {
    vi.mocked(getCurrentArrivals).mockResolvedValue({
      ...arrivalsResponse,
      trains: [arrivalsResponse.trains[0], { ...arrivalsResponse.trains[0], train_no: "9", terminus: "신도림", stations_away: 2 }],
    });
    await open(awaiting);
    expect(screen.getByTestId("chosen-train")).toHaveTextContent("성수행");
    act(() => map.props.onTrainTap("9"));
    expect(screen.getByTestId("chosen-train")).toHaveTextContent("신도림행");
  });

  it("closes the stop list when the next ride starts", async () => {
    await open(riding);
    await tap("역삼");
    expect(screen.getByRole("list")).toBeInTheDocument();
    await refresh({ ...riding, leg_idx: 1, leg_count: 2 } as CurrentJourneyResponse);
    expect(screen.queryByRole("list")).toBeNull();
  });
});

describe("a failed send", () => {
  it("can wait: home shows until the server says something new", async () => {
    await open(failed);
    await tap("나중에");
    expect(region("저장한 경로")).toBeInTheDocument();
    expect(map.props.scene.key).toMatch(/^home:/);
    await refresh({ ...failed } as CurrentJourneyResponse); // unlocking the phone isn't news
    expect(region("저장한 경로")).toBeInTheDocument();
    await refresh(pushing);
    expect(region("여정 마침")).toBeInTheDocument();
    await refresh({ ...failed } as CurrentJourneyResponse);
    expect(region("여정 마침")).toBeInTheDocument();
  });
});

describe("when the journey doesn't load", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  /** Long enough for the quick retries to run out. */
  const giveUp = () => act(async () => { await vi.advanceTimersByTimeAsync(4_000); });

  it("says so, offers no home screen, and shows that a retry is under way", async () => {
    vi.mocked(getCurrentJourney).mockRejectedValue(new Error("offline"));
    render(<JourneyApp />);
    await giveUp();
    expect(screen.getByRole("alert")).toHaveTextContent("여정 정보를 불러오지 못했어요.");
    expect(region("저장한 경로")).toBeNull();

    vi.mocked(getCurrentJourney).mockReturnValue(new Promise(() => {}));
    await tap("다시 시도");
    expect(button("다시 시도 중…")).toBeDisabled();

    await refresh(riding);
    expect(region("타고 가는 중")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leaves the connection to the first answer before loading the map", async () => {
    vi.mocked(getCurrentJourney).mockReturnValue(new Promise(() => {}));
    render(<JourneyApp />);
    await giveUp();
    expect(map.mounts).toBe(0);
    await refresh(riding);
    expect(map.mounts).toBe(1);
  });

  it("keeps the current screen when a later refresh fails", async () => {
    await open(riding);
    vi.mocked(getCurrentJourney).mockRejectedValue(new Error("offline"));
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(screen.queryByRole("alert")).toBeNull();
    await giveUp();
    expect(screen.getByRole("alert")).toHaveTextContent("여정 정보를 불러오지 못했어요.");
    expect(region("타고 가는 중")).toBeInTheDocument();
  });
});

describe("settings and search", () => {
  it("opens settings over the ride and returns to it", async () => {
    await open(riding);
    await tap("설정");
    expect(screen.getByRole("heading", { name: "설정" })).toBeInTheDocument();
    await tap("닫기");
    await settleHistory();
    expect(screen.queryByRole("heading", { name: "설정" })).toBeNull();
    expect(region("타고 가는 중")).toBeInTheDocument();
  });

  it("closes search once a ride starts", async () => {
    await open(idleJourneySnapshot);
    await tap("다른 역으로 가기");
    await search();
    answer(awaiting);
    await tap(/^52분 ?환승/);
    await settleHistory();
    expect(screen.queryByRole("combobox", { name: "출발역" })).toBeNull();
    expect(region("열차 고르기")).toBeInTheDocument();
  });

  it("shows a route saved from search on the home screen", async () => {
    await open(idleJourneySnapshot);
    await tap("다른 역으로 가기");
    await search();
    await tap("52분 경로 저장");
    fireEvent.change(screen.getByRole("textbox", { name: "경로 이름" }), { target: { value: "퇴근" } });
    await tap("저장");
    await settleHistory();
    expect(button(/^퇴근/)).toBeInTheDocument();
    expect(button(/^출근/)).toBeInTheDocument();
  });

  it("adds a route from settings and returns there", async () => {
    await open(idleJourneySnapshot);
    await tap("설정");
    await tap("경로 추가");
    await search();
    await tap(/^52분/);
    fireEvent.change(screen.getByRole("textbox", { name: "경로 이름" }), { target: { value: "퇴근" } });
    await tap("저장");
    await settleHistory();
    expect(within(region("설정")!).getByRole("button", { name: /^퇴근/ })).toBeInTheDocument();
    expect(startJourney).not.toHaveBeenCalled();
  });

  it("can load the saved routes again", async () => {
    vi.mocked(getSavedRoutes).mockRejectedValueOnce(new Error("offline"));
    await open(idleJourneySnapshot);
    expect(screen.getByText("저장한 경로를 불러오지 못했어요.")).toBeInTheDocument();
    await tap("다시 시도");
    expect(button(/^출근/)).toBeInTheDocument();
  });
});
