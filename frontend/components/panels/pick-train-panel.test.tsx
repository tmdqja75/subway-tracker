import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, boardCurrentJourney, cancelCurrentJourney, getCurrentArrivals } from "../../lib/api";
import { selectableTrains } from "../../lib/trains";
import type { ActiveJourneySnapshot, ArrivingTrain, CurrentArrivalsResponse, OnboardTrain } from "../../lib/types";
import { activeJourneySnapshot, arrivingTrain } from "../../test/fixtures";
import { PickTrainPanel, pickTrainScene } from "./pick-train-panel";

vi.mock("../../lib/api", async (original) => ({
  ...await original<typeof import("../../lib/api")>(),
  boardCurrentJourney: vi.fn(),
  cancelCurrentJourney: vi.fn(),
  getCurrentArrivals: vi.fn(),
}));

type Awaiting = Extract<ActiveJourneySnapshot, { state: "awaiting_board" }>;
const leg = {
  ...activeJourneySnapshot.leg, line_key: "4호선", start: "상계", end: "쌍문",
  stations: ["상계", "노원", "창동", "쌍문"].map((name, index) => ({ index, name, lat: 37, lon: 127 + index })),
  shape: [],
};
const before = ["오남", "진접", "별내별가람", "불암산"].map((name, i) => ({ name, lat: 37, lon: 123 + i }));

function journey(change: Partial<Awaiting> = {}): Awaiting {
  return { ...activeJourneySnapshot, state: "awaiting_board", leg, train: null, tracking_mode: null, transfer: null, ...change } as Awaiting;
}
const coming = (train_no: string, terminus: string, stations_away: number, more = {}): ArrivingTrain => ({
  ...arrivingTrain, train_no, terminus, stations_away, status: "arrived", ...more,
});
const ahead = (train_no: string, terminus: string, station_index: number): OnboardTrain => ({
  train_no, line_name: "4호선", terminus, direction_label: "", station_name: leg.stations[station_index].name,
  station_index, status: "arrived", observed_at: 0, matches_direction: true, is_express: false,
});
const list = (trains: ArrivingTrain[], already_onboard: OnboardTrain[] = []): CurrentArrivalsResponse => ({
  covered: true, trains, already_onboard, before,
});
const usual = list([coming("near", "오이도", 1), coming("far", "사당", 2)], [ahead("gone", "안산", 2)]);

const onRefresh = vi.fn();
const onScene = vi.fn();
const onDiagramToggle = vi.fn();
function panel(props = {}) {
  return (
    <PickTrainPanel
      diagramOpen={false}
      journey={journey()}
      onDiagramToggle={onDiagramToggle}
      onRefresh={onRefresh}
      onScene={onScene}
      tappedTrain={null}
      {...props}
    />
  );
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const chosen = () => screen.getByTestId("chosen-train").textContent;
const scene = () => onScene.mock.lastCall![0] as ReturnType<typeof pickTrainScene>;
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.mocked(getCurrentArrivals).mockResolvedValue(usual);
  vi.mocked(boardCurrentJourney).mockResolvedValue({ ok: true });
  vi.mocked(cancelCurrentJourney).mockResolvedValue({ ok: true });
});
afterEach(() => vi.useRealTimers());

describe("choosing a train", () => {
  it("puts every train on the map and picks the nearest that hasn't left", async () => {
    render(panel());
    await settle();
    expect(scene().trains.map((train) => [train.id, train.selected, train.quiet])).toEqual([
      ["near", true, false], ["far", false, false], ["gone", false, true],
    ]);
    expect(chosen()).toBe("오이도행1정거장 전");
    expect(button("상계")).toBeInTheDocument();
    expect(screen.getByText("불암산")).toBeInTheDocument();
  });

  it("boards a train still to come", async () => {
    render(panel());
    await settle();
    fireEvent.click(button("이 열차 타기"));
    fireEvent.click(button("이 열차 타기"));
    await settle();
    expect(vi.mocked(boardCurrentJourney).mock.calls.map((call) => call.slice(0, 2))).toEqual([["near", false]]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(button("이 열차 타기")).toBeDisabled();
  });

  it("takes a tap on the map, and boards a train ahead as already ridden", async () => {
    const { rerender } = render(panel());
    await settle();
    rerender(panel({ tappedTrain: { id: "gone", at: 1 } }));
    expect(chosen()).toBe("안산행창동 도착");
    expect(onDiagramToggle).not.toHaveBeenCalled();
    fireEvent.click(button("이 열차 타기"));
    await settle();
    expect(vi.mocked(boardCurrentJourney).mock.calls[0].slice(0, 2)).toEqual(["gone", true]);
  });

  it("takes a tap in the stop list, then closes it", async () => {
    const { rerender } = render(panel({ diagramOpen: true }));
    await settle();
    fireEvent.click(button("사당행, 2정거장 전"));
    expect(onDiagramToggle).toHaveBeenCalledTimes(1);
    rerender(panel());
    expect(chosen()).toBe("사당행2정거장 전");
  });

  it("keeps the choice after a refresh, even once that train has left", async () => {
    render(panel());
    await settle();
    vi.mocked(getCurrentArrivals).mockResolvedValue(list([coming("far", "사당", 1)], [ahead("near", "오이도", 1)]));
    await wait(15_000);
    expect(chosen()).toBe("오이도행노원 도착");
  });

  it("goes back to the nearest train when the chosen one is gone", async () => {
    render(panel({ tappedTrain: { id: "far", at: 1 } }));
    await settle();
    expect(chosen()).toBe("사당행2정거장 전");
    vi.mocked(getCurrentArrivals).mockResolvedValue(list([coming("next", "안산", 1)]));
    await wait(15_000);
    expect(chosen()).toBe("안산행1정거장 전");
  });

  it("says when the train can't be boarded any more and gets a fresh list", async () => {
    render(panel());
    await settle();
    vi.mocked(boardCurrentJourney).mockRejectedValueOnce(new ApiError("selected train is no longer approaching", 409));
    vi.mocked(getCurrentArrivals).mockResolvedValue(list([coming("far", "사당", 1)]));
    fireEvent.click(button("이 열차 타기"));
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("그 열차는 이제 탈 수 없어요. 다른 열차를 골라 주세요.");
    expect(getCurrentArrivals).toHaveBeenCalledTimes(2);
    expect(chosen()).toBe("사당행1정거장 전");
    expect(button("이 열차 타기")).toBeEnabled();
  });
});

describe("the stop list", () => {
  const rows = () => screen.getAllByRole("listitem").map((item) => item.textContent);

  it("shows three earlier stops, then this ride's, opened at boarding", async () => {
    render(panel({ diagramOpen: true }));
    await settle();
    expect(rows()).toEqual(["진접", "별내별가람", "불암산", "상계", "노원", "창동", "쌍문"]);
    expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("상계");
  });

  it("reaches back to the farthest train", async () => {
    vi.mocked(getCurrentArrivals).mockResolvedValue(list([coming("far", "사당", 3, { status: "approaching" })]));
    render(panel({ diagramOpen: true }));
    await settle();
    expect(rows()[0]).toBe("오남");
  });
});

describe("without trains", () => {
  it("offers a plain 탑승 on a line with no live data, asking the server for nothing", async () => {
    render(panel({ journey: journey({ leg: { ...leg, covered: false } }) }));
    await wait(30_000);
    expect(getCurrentArrivals).not.toHaveBeenCalled();
    fireEvent.click(button("탑승"));
    await settle();
    expect(vi.mocked(boardCurrentJourney).mock.calls[0].slice(0, 2)).toEqual([null, false]);
  });

  it.each([
    ["the list is empty", () => vi.mocked(getCurrentArrivals).mockResolvedValueOnce(list([]))],
    ["the feed fails", () => vi.mocked(getCurrentArrivals).mockRejectedValueOnce(new ApiError("down", 502))],
  ])("offers the same when %s, until trains return", async (_, arrange) => {
    arrange();
    render(panel());
    await settle();
    expect(button("탑승")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "이 열차 타기" })).toBeNull();
    await wait(15_000);
    expect(chosen()).toBe("오이도행1정거장 전");
    expect(screen.queryByRole("button", { name: "탑승" })).toBeNull();
  });

  it("doesn't offer to board before the first list arrives", () => {
    vi.mocked(getCurrentArrivals).mockReturnValue(new Promise(() => {}));
    render(panel());
    expect(screen.queryByRole("button", { name: "탑승" })).toBeNull();
    expect(button("이 열차 타기")).toBeDisabled();
  });
});

describe("on a timetable line", () => {
  const NOTE = "시간표 기준 · 실제와 다를 수 있어요";
  const scheduled = (props = {}) => panel({ journey: journey({ leg: { ...leg, timetable: true } }), ...props });
  const boarded = () => vi.mocked(boardCurrentJourney).mock.calls.map((call) => call.slice(0, 2));

  it("offers 탑승 when every train has left, but still lets the rider pick one", async () => {
    vi.mocked(getCurrentArrivals).mockResolvedValue(list([], [ahead("gone", "안산", 2)]));
    const { rerender } = render(scheduled());
    await settle();
    expect(button("탑승")).toBeEnabled();
    expect(chosen()).toBe("시간표에 곧 올 열차가 없어요.");
    expect(screen.queryByRole("button", { name: "이 열차 타기" })).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(scene().trains.map((train) => [train.id, train.selected])).toEqual([["gone", false]]);

    rerender(scheduled({ tappedTrain: { id: "gone", at: 1 } }));
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    fireEvent.click(button("이 열차 타기"));
    await settle();
    expect(boarded()).toEqual([["gone", true]]);
  });

  it("boards without a train from 탑승", async () => {
    vi.mocked(getCurrentArrivals).mockResolvedValue(list([], [ahead("gone", "안산", 2)]));
    render(scheduled());
    await settle();
    fireEvent.click(button("탑승"));
    await settle();
    expect(boarded()).toEqual([[null, false]]);
  });

  it("marks a scheduled train and can board without it", async () => {
    render(scheduled());
    await settle();
    expect(chosen()).toBe("오이도행1정거장 전");
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    fireEvent.click(button("더 보기"));
    fireEvent.click(button("열차 없이 탑승"));
    await settle();
    expect(boarded()).toEqual([[null, false]]);
  });

  it("keeps the chosen train once it leaves with the rider on it", async () => {
    render(scheduled());
    await settle();
    vi.mocked(getCurrentArrivals).mockResolvedValue(list([coming("far", "사당", 1)], [ahead("near", "오이도", 1)]));
    await wait(15_000);
    expect(chosen()).toBe("오이도행노원 도착");
  });

  it("changes nothing on a live line", async () => {
    render(panel());
    await settle();
    expect(screen.queryByText(NOTE)).toBeNull();
    fireEvent.click(button("더 보기"));
    expect(screen.queryByRole("button", { name: "열차 없이 탑승" })).toBeNull();
  });
});

describe("refreshing", () => {
  it("asks again 15 seconds after each answer", async () => {
    render(panel());
    await settle();
    await wait(14_999);
    expect(getCurrentArrivals).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(getCurrentArrivals).toHaveBeenCalledTimes(2);
  });

  it("asks at once when the phone is unlocked, and drops the older answer", async () => {
    let answerLate!: (value: CurrentArrivalsResponse) => void;
    vi.mocked(getCurrentArrivals).mockReturnValueOnce(new Promise((resolve) => (answerLate = resolve)));
    render(panel());
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(getCurrentArrivals).toHaveBeenCalledTimes(2);
    expect(vi.mocked(getCurrentArrivals).mock.calls[0][0]!.aborted).toBe(true);
    await act(async () => answerLate(list([coming("stale", "당고개", 1)])));
    expect(chosen()).toBe("오이도행1정거장 전");
  });

  it("stops when the panel goes away", async () => {
    const { unmount } = render(panel());
    await settle();
    unmount();
    await wait(60_000);
    expect(getCurrentArrivals).toHaveBeenCalledTimes(1);
  });
});

it("asks before cancelling the trip", async () => {
  render(panel());
  await settle();
  fireEvent.click(button("더 보기"));
  fireEvent.click(button("여정 취소"));
  expect(cancelCurrentJourney).not.toHaveBeenCalled();
  fireEvent.click(button("취소하기"));
  await settle();
  expect(cancelCurrentJourney).toHaveBeenCalledTimes(1);
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

describe("pickTrainScene", () => {
  const trains = selectableTrains(leg, list(
    [coming("near", "오이도", 1), coming("far", "사당", 4)], [ahead("gone", "안산", 2)],
  ));

  it("frames boarding, the chosen train and trains within three stops", () => {
    const at = (id: string) => trains.find((train) => train.trainNo === id)!.position;
    expect(pickTrainScene(leg, trains, "near", before).camera).toEqual({
      mode: "fit", points: [[37, 127], at("near"), at("gone")],
    });
    expect(pickTrainScene(leg, trains, "far", before).camera).toEqual({
      mode: "fit", points: [[37, 127], at("near"), at("far"), at("gone")],
    });
  });

  it("keeps its key while trains move or are chosen", () => {
    const key = pickTrainScene(leg, trains, "near", before).key;
    expect(pickTrainScene(leg, trains.slice(1), "far", before.slice(1)).key).toBe(key);
    expect(pickTrainScene({ ...leg, start: "노원" }, trains, "near", before).key).not.toBe(key);
  });

  it("names boarding only, and leaves out earlier stops with no known place", () => {
    const { stops, lines } = pickTrainScene(leg, trains, "near", [{ name: "오남", lat: null, lon: null }, ...before.slice(1)]);
    expect(stops.filter((stop) => stop.label).map((stop) => [stop.name, stop.size])).toEqual([["상계", "large"]]);
    expect(stops.filter((stop) => stop.pulse).map((stop) => stop.name)).toEqual(["상계"]);
    expect(stops.map((stop) => stop.name)).toEqual(["진접", "별내별가람", "불암산", "상계", "노원", "창동", "쌍문"]);
    expect(lines.map((line) => line.color)).toEqual(["#00A4E3", "#00A4E3"]);
  });

  it("still frames the ride when there are no trains", () => {
    const { camera } = pickTrainScene(leg, [], null, []);
    expect(camera).toEqual({ mode: "fit", points: [[37, 127], [37, 128], [37, 129], [37, 130]] });
  });
});
