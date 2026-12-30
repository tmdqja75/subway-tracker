import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  commitCurrentJourneyTimeline,
  dismissCurrentJourney,
  getCurrentJourneyPoints,
  retryCurrentJourneyPush,
} from "../../lib/api";
import type { TrackPoint } from "../../lib/types";
import { activeJourneySnapshot, pushFailedJourneySnapshot, savedRoute, trackPoint } from "../../test/fixtures";
import { type FinishedJourney, FinishedPanel, finishedScene } from "./finished-panel";

vi.mock("../../lib/api", async (original) => ({
  ...await original<typeof import("../../lib/api")>(),
  commitCurrentJourneyTimeline: vi.fn(),
  dismissCurrentJourney: vi.fn(),
  getCurrentJourneyPoints: vi.fn(),
  retryCurrentJourneyPush: vi.fn(),
}));

const trip = {
  legs: savedRoute.itinerary.legs.map((leg) => ({ ...leg, start: leg.start_name, end: leg.end_name })),
};
const progress = { sent_points: 5, total_points: 5, remaining_points: 0, progress_percent: 100 };
const done = { ...activeJourneySnapshot, trip, state: "completed", transfer: progress } as FinishedJourney;
const sending = { ...done, state: "pushing", transfer: { ...progress, progress_percent: 40 } } as FinishedJourney;
const failed = { ...done, state: "push_failed", transfer: pushFailedJourneySnapshot.transfer } as FinishedJourney;
const early = { ...done, ended_early: true };
const points: TrackPoint[] = [trackPoint, { ...trackPoint, lat: 37.51, lon: 127.05 }];

const calls = { onRefresh: vi.fn(), onScene: vi.fn(), onLater: vi.fn() };
const panel = (journey: FinishedJourney) => <FinishedPanel journey={journey} {...calls} />;
const button = (name: string) => screen.getByRole("button", { name });
const tap = (name: string) => act(async () => { fireEvent.click(button(name)); });
const settle = () => act(async () => {});
const scene = () => calls.onScene.mock.lastCall![0] as ReturnType<typeof finishedScene>;

beforeEach(() => {
  vi.resetAllMocks();
  for (const call of [commitCurrentJourneyTimeline, dismissCurrentJourney, retryCurrentJourneyPush]) {
    vi.mocked(call).mockResolvedValue({ ok: true });
  }
  vi.mocked(getCurrentJourneyPoints).mockResolvedValue(points);
});

describe("FinishedPanel", () => {
  it("shows how far sending has got", () => {
    render(panel(sending));
    expect(screen.getByRole("progressbar", { name: "기록을 보내는 중" })).toHaveAttribute("value", "40");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says where the rider arrived, then leaves", async () => {
    render(panel(done));
    expect(screen.getByRole("heading", { name: "선릉 도착" })).toBeInTheDocument();
    await tap("완료");
    await tap("완료");
    expect(dismissCurrentJourney).toHaveBeenCalledTimes(1);
    expect(calls.onRefresh).toHaveBeenCalledTimes(1);
    expect(getCurrentJourneyPoints).not.toHaveBeenCalled();
  });

  it("merges once, says so and can still finish", async () => {
    render(panel(done));
    act(() => { fireEvent.click(button("타임라인에 합치기")); fireEvent.click(button("타임라인에 합치기")); });
    await settle();
    expect(commitCurrentJourneyTimeline).toHaveBeenCalledTimes(1);
    expect(screen.getByText("타임라인에 합쳤어요")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "타임라인에 합치기" })).toBeNull();
    expect(button("완료")).toBeEnabled();
  });

  it("remembers an earlier merge", () => {
    render(panel({ ...done, merged: true }));
    expect(screen.getByText("타임라인에 합쳤어요")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "타임라인에 합치기" })).toBeNull();
  });

  it("lets the rider merge again after an error", async () => {
    vi.mocked(commitCurrentJourneyTimeline).mockRejectedValueOnce(new Error("HTTP 502"));
    render(panel(done));
    await tap("타임라인에 합치기");
    expect(screen.getByRole("alert")).toHaveTextContent("타임라인에 합치지 못했어요. 잠시 후 다시 시도해 주세요.");
    expect(button("타임라인에 합치기")).toBeEnabled();
  });

  it("explains a failed send without technical detail", async () => {
    render(panel(failed));
    expect(screen.getByText("전송 중 네트워크 오류가 발생했어요.")).toBeInTheDocument();
    expect(screen.getByText("기록은 그대로 저장되어 있어요.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("upstream timed out");
    await tap("나중에");
    expect(calls.onLater).toHaveBeenCalledTimes(1);
  });

  it("sends again once per tap, and again if that attempt fails too", async () => {
    const { rerender } = render(panel(failed));
    act(() => { fireEvent.click(button("다시 보내기")); fireEvent.click(button("다시 보내기")); });
    await settle();
    expect(retryCurrentJourneyPush).toHaveBeenCalledTimes(1);
    expect(calls.onRefresh).toHaveBeenCalledTimes(1);
    expect(button("다시 보내기")).toBeDisabled();

    rerender(panel({ ...failed })); // the refreshed journey: it already failed again
    expect(button("다시 보내기")).toBeEnabled();
  });

  it("unlocks when asking to send again fails", async () => {
    vi.mocked(retryCurrentJourneyPush).mockRejectedValueOnce(new Error("offline"));
    render(panel(failed));
    await tap("다시 보내기");
    expect(screen.getByRole("alert")).toHaveTextContent("다시 보내지 못했어요. 잠시 후 다시 시도해 주세요.");
    expect(button("다시 보내기")).toBeEnabled();
  });

  it("maps only what was recorded when the ride ended early", async () => {
    const { rerender } = render(panel(early));
    expect(screen.getByRole("heading", { name: "기록을 저장했어요" })).toBeInTheDocument();
    expect(scene().lines).toEqual([]);
    await settle();
    expect(scene()).toEqual(finishedScene(early, points));
    rerender(panel({ ...early }));
    await settle();
    expect(getCurrentJourneyPoints).toHaveBeenCalledTimes(1);
  });

  it("maps no route when the recorded points don't load", async () => {
    vi.mocked(getCurrentJourneyPoints).mockRejectedValue(new Error("offline"));
    render(panel(early));
    await settle();
    expect(scene()).toMatchObject({ lines: [], stops: [] });
  });
});

describe("finishedScene", () => {
  it("draws the whole trip in its line colors", () => {
    const { lines, stops, key } = finishedScene(done, null);
    expect(lines.map((line) => line.color)).toEqual(["#00A4E3", "#00A84D", "#F5A200"]);
    expect(stops.filter((stop) => stop.label).map((stop) => stop.name)).toEqual(["상계", "선릉"]);
    expect(finishedScene(sending, null).key).toBe(key);
  });

  it("frames the recorded points of a ride ended early", () => {
    const recorded = points.map((point) => [point.lat, point.lon]);
    const scene = finishedScene(early, points);
    expect(scene.lines.map((line) => line.path)).toEqual([recorded]);
    expect(scene.camera).toEqual({ mode: "fit", points: recorded });
    expect(finishedScene(early, null).key).not.toBe(scene.key); // the camera moves once they load
    expect(finishedScene(early, []).camera).toEqual({ mode: "fit", points: [[37, 127]] });
  });
});
