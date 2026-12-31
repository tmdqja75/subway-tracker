import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, addSavedRoute, getRouteHistory, searchRoutes, searchStations, startJourney } from "../../lib/api";
import type { Itinerary, Station } from "../../lib/types";
import { itinerary, savedRoute, station } from "../../test/fixtures";
import { SearchPanel } from "./search-panel";

vi.mock("../../lib/api", async (original) => ({
  ...await original<typeof import("../../lib/api")>(),
  addSavedRoute: vi.fn(),
  getRouteHistory: vi.fn(),
  searchRoutes: vi.fn(),
  searchStations: vi.fn(),
  startJourney: vi.fn(),
}));

const jamsil: Station = { ...station, station_id: "0216", name: "잠실" };
const calls = { onStarted: vi.fn(), onSaved: vi.fn(), onClose: vi.fn() };
const field = (name: string) => screen.getByRole("combobox", { name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tap = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

async function open(mode: "start" | "save" = "start") {
  const view = render(<SearchPanel mode={mode} {...calls} />);
  await act(async () => {});
  return view;
}
async function search() {
  type("출발역", "강남");
  type("도착역", "잠실");
  await tap("경로 찾기");
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getRouteHistory).mockResolvedValue({ most_used: [{ start: jamsil, end: station }], recent: [{ start: station, end: jamsil }] });
  vi.mocked(searchStations).mockResolvedValue([]);
  vi.mocked(searchRoutes).mockResolvedValue([savedRoute.itinerary, itinerary]);
  vi.mocked(startJourney).mockResolvedValue({ journey_id: 1, state: "awaiting_board" });
  vi.mocked(addSavedRoute).mockResolvedValue(savedRoute);
});

describe("asking for a route", () => {
  it("needs both stations", async () => {
    await open();
    await tap("경로 찾기");
    expect(field("출발역")).toHaveAccessibleDescription("출발역을 입력해 주세요.");
    expect(field("도착역")).toHaveAccessibleDescription("도착역을 입력해 주세요.");
    expect(searchRoutes).not.toHaveBeenCalled();
  });

  it("fills in a recent route with its exact stations; there is no most used list", async () => {
    await open();
    expect(screen.queryByRole("button", { name: "잠실에서 강남" })).toBeNull();
    await tap("경유역 추가");
    await tap("강남에서 잠실");
    expect(screen.queryByRole("combobox", { name: "경유역 1" })).toBeNull();
    await tap("경로 찾기");
    expect(searchRoutes).toHaveBeenCalledExactlyOnceWith(
      { start: "강남", end: "잠실", start_id: "0222", end_id: "0216" }, expect.any(AbortSignal),
    );
  });

  it("still searches when recent routes don't load", async () => {
    vi.mocked(getRouteHistory).mockRejectedValue(new Error("offline"));
    await open();
    await search();
    expect(searchRoutes).toHaveBeenCalledTimes(1);
  });

  it("passes up to three via stations in order, without the blank ones", async () => {
    vi.useFakeTimers();
    vi.mocked(searchStations).mockImplementation(async (query) =>
      query === "건대" ? [{ ...station, station_id: "0212", name: "건대입구" }] : []);
    await open();
    for (let i = 0; i < 3; i++) await tap("경유역 추가");
    expect(screen.queryByRole("button", { name: "경유역 추가" })).toBeNull();
    type("경유역 3", "사당");
    await tap("경유역 2 삭제");
    type("경유역 1", "건대");
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("option", { name: "건대입구 2호선" }));
    await tap("경유역 추가");
    await search();
    expect(vi.mocked(searchRoutes).mock.calls[0][0]).toEqual({
      start: "강남", end: "잠실", vias: [{ name: "건대입구", station_id: "0212" }, { name: "사당" }],
    });
  });

  it("searches once at a time and says why nothing was found", async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(searchRoutes).mockReturnValueOnce(new Promise<Itinerary[]>((_, reject) => (fail = reject)));
    await open();
    await search();
    expect(button("경로를 찾는 중")).toBeDisabled();
    await act(async () => fail(new Error("offline")));
    expect(screen.getByRole("alert")).toHaveTextContent("경로를 찾지 못했어요. 잠시 후 다시 시도해 주세요.");

    vi.mocked(searchRoutes).mockRejectedValueOnce(new ApiError("같은 역이 연달아 있어요: 강남", 400));
    await tap("경로 찾기");
    expect(screen.getByRole("alert")).toHaveTextContent("같은 역이 연달아 있어요: 강남");
  });

  it("stops asking when closed", async () => {
    vi.mocked(searchRoutes).mockReturnValue(new Promise(() => {}));
    const { unmount } = await open();
    await search();
    await tap("닫기");
    expect(calls.onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(vi.mocked(searchRoutes).mock.calls[0][1]!.aborted).toBe(true);
    expect(vi.mocked(getRouteHistory).mock.calls[0][0]!.aborted).toBe(true);
  });
});

describe("choosing a result", () => {
  it("shows time, transfers and one row per line, and no fare or walking", async () => {
    const [first, ...others] = savedRoute.itinerary.legs;
    const uncovered = { ...first, line_key: null, route: "신림선" };
    vi.mocked(searchRoutes).mockResolvedValue([
      { ...savedRoute.itinerary, legs: [first, ...others] }, { ...itinerary, legs: [uncovered] },
    ]);
    await open();
    await search();
    const rows = [first, ...others].map((leg, i) => `${["4", "2", "수인분당"][i]}${leg.start_name}${Math.ceil(leg.section_time / 60)}분`);
    expect(button(/^52분 ?환승/).textContent).toBe(`52분환승 2회${rows.join("")}`);
    expect(button(/^7분 ?환승/).textContent).toMatch(/^7분환승 없음신림/);
    expect(screen.getByRole("img", { name: "수인분당선" })).toHaveTextContent("수인분당");
    expect(document.body.textContent).not.toMatch(/\d원|도보/);
    expect(screen.queryByRole("button", { name: "강남에서 잠실" })).toBeNull();
  });

  it("drops the results once a station changes", async () => {
    await open();
    await search();
    type("도착역", "사당");
    expect(screen.queryByRole("button", { name: /^52분 ?환승/ })).toBeNull();
  });

  it("starts the ride", async () => {
    await open();
    await search();
    await tap(/^52분 ?환승/);
    await tap(/^7분 ?환승/);
    expect(vi.mocked(startJourney).mock.calls.map((call) => call[0])).toEqual([{ itinerary: savedRoute.itinerary }]);
    expect(calls.onStarted).toHaveBeenCalledTimes(1);
  });

  it("says when the ride couldn't start", async () => {
    vi.mocked(startJourney).mockRejectedValueOnce(new Error("offline"));
    await open();
    await search();
    await tap(/^52분 ?환승/);
    expect(screen.getByRole("alert")).toHaveTextContent("여정을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
    expect(button(/^52분 ?환승/)).toBeEnabled();
  });

  it("saves a result under a name without starting it", async () => {
    await open();
    await search();
    await tap("52분 경로 저장");
    fireEvent.change(screen.getByRole("textbox", { name: "경로 이름" }), { target: { value: "출근" } });
    await tap("저장");
    expect(vi.mocked(addSavedRoute).mock.calls[0].slice(0, 2)).toEqual(["출근", savedRoute.itinerary]);
    expect(calls.onSaved).toHaveBeenCalledExactlyOnceWith(savedRoute);
    expect(startJourney).not.toHaveBeenCalled();
  });

  it("only saves when opened from settings", async () => {
    await open("save");
    await search();
    expect(screen.queryByRole("button", { name: "52분 경로 저장" })).toBeNull();
    await tap(/^52분 ?환승/);
    expect(startJourney).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "경로 이름" }), { target: { value: "출근" } });
    await tap("저장");
    expect(calls.onSaved).toHaveBeenCalledExactlyOnceWith(savedRoute);
  });
});
