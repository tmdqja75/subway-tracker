import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  alightCurrentJourney,
  cancelCurrentJourney,
  markCurrentJourneyMissed,
  stopAndSendCurrentJourney,
} from "../../lib/api";
import type { Coordinate, OnTrainJourney, TrainApproach, TrainStatus } from "../../lib/types";
import { activeJourneySnapshot, arrivingTrain } from "../../test/fixtures";
import { selectableTrains } from "../../lib/trains";
import { RidePanel, rideScene } from "./ride-panel";

vi.mock("../../lib/api", async (original) => ({
  ...await original<typeof import("../../lib/api")>(),
  alightCurrentJourney: vi.fn(),
  cancelCurrentJourney: vi.fn(),
  markCurrentJourneyMissed: vi.fn(),
  stopAndSendCurrentJourney: vi.fn(),
}));

const names = ["상계", "노원", "창동", "동대문역사문화공원"];
const leg = {
  ...activeJourneySnapshot.leg, line_key: "4호선", start: names[0], end: names[3], section_time: 1_200,
  stations: names.map((name, index) => ({ index, name, lat: 37, lon: 127 + index })),
  shape: names.map((_, index) => [37, 127 + index] as Coordinate),
};
const train = (status: string, index: number | null): TrainStatus => ({
  ...activeJourneySnapshot.train, station_index: index, status, lat: 37, lon: 127 + (index ?? 0),
});
function journey(change: Partial<OnTrainJourney> = {}): OnTrainJourney {
  const other = { ...activeJourneySnapshot.trip.legs[0], end: "선릉" };
  return {
    ...activeJourneySnapshot, leg, leg_idx: 0, leg_count: 2, trip: { legs: [other, other] },
    train: train("departed", 1), ...change,
  } as OnTrainJourney;
}

const onRefresh = vi.fn();
const onScene = vi.fn();
function panel(ride = journey(), props = {}) {
  return (
    <RidePanel diagramOpen={false} journey={ride} onDiagramToggle={() => {}} onRefresh={onRefresh} onScene={onScene} {...props} />
  );
}
const button = (name: string) => screen.getByRole("button", { name });
const openMenu = () => fireEvent.click(button("더 보기"));

beforeEach(() => {
  vi.resetAllMocks();
  for (const call of [alightCurrentJourney, cancelCurrentJourney, markCurrentJourneyMissed, stopAndSendCurrentJourney]) {
    vi.mocked(call).mockResolvedValue({ ok: true });
  }
});

describe("RidePanel", () => {
  it("shows the next stop, where to change and the minutes left", () => {
    render(panel());
    expect(button("창동")).toBeInTheDocument();
    expect(screen.getByText("노원")).toBeInTheDocument();
    expect(screen.getByTestId("ride-goal")).toHaveTextContent(/^동대문역사문화공원에서 환승14분$/);
  });

  it("says where to get off on the last ride", () => {
    render(panel(journey({ leg_idx: 1, leg: { ...leg, end: "선릉" } })));
    expect(screen.getByTestId("ride-goal")).toHaveTextContent("선릉에서 내리기");
  });

  it("opens the stop list from the centre name", () => {
    const onDiagramToggle = vi.fn();
    const { rerender } = render(panel(journey(), { onDiagramToggle }));
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.click(button("창동"));
    expect(onDiagramToggle).toHaveBeenCalledTimes(1);

    rerender(panel(journey(), { diagramOpen: true }));
    expect(screen.getAllByRole("listitem").map((item) => [item.textContent, item.dataset.state])).toEqual([
      ["상계", "passed"], ["노원", "passed"], ["창동", "current"], ["동대문역사문화공원", "ahead"],
    ]);
  });

  it("waits for a train that hasn't come, without blocking getting off", async () => {
    render(panel(journey({ train: train("before_leg", null) })));
    expect(button("상계")).toBeInTheDocument();
    expect(screen.getByText("열차를 기다리는 중")).toBeInTheDocument();
    expect(screen.queryByText(/분$/)).toBeNull();
    expect(screen.queryByRole("button", { name: "내렸어요" })).toBeNull();

    openMenu();
    fireEvent.click(button("내렸어요"));
    await waitFor(() => expect(alightCurrentJourney).toHaveBeenCalledTimes(1));
  });

  it("switches trains at once but asks before ending or cancelling", async () => {
    const { unmount } = render(panel());
    openMenu();
    fireEvent.click(button("다른 열차를 탔어요"));
    await waitFor(() => expect(markCurrentJourneyMissed).toHaveBeenCalledTimes(1));
    unmount();

    const stopping = render(panel());
    openMenu();
    fireEvent.click(button("여기까지 저장하고 끝내기"));
    expect(stopAndSendCurrentJourney).not.toHaveBeenCalled();
    fireEvent.click(button("저장하고 끝내기"));
    await waitFor(() => expect(stopAndSendCurrentJourney).toHaveBeenCalledTimes(1));
    stopping.unmount();

    render(panel());
    openMenu();
    fireEvent.click(button("여정 취소"));
    expect(cancelCurrentJourney).not.toHaveBeenCalled();
    fireEvent.click(button("취소하기"));
    await waitFor(() => expect(cancelCurrentJourney).toHaveBeenCalledTimes(1));
    expect(onRefresh).toHaveBeenCalledTimes(3);
  });

  it("says when the position comes from the timetable", () => {
    const { rerender } = render(panel());
    expect(screen.queryByText(/시간표로 추정/)).toBeNull();
    rerender(panel(journey({ tracking_mode: "timer", train: train("estimated", 1) })));
    expect(screen.getByText("실시간 위치가 없어 시간표로 추정하고 있어요.")).toBeInTheDocument();
  });

  it("says when the train is only a scheduled one", () => {
    const note = () => screen.queryByText("시간표 기준 · 실제와 다를 수 있어요");
    const scheduled = { ...leg, timetable: true };
    const { rerender } = render(panel());
    expect(note()).toBeNull();
    rerender(panel(journey({ leg: scheduled })));
    expect(note()).toBeInTheDocument();
    rerender(panel(journey({ leg: scheduled, tracking_mode: "timer", train: train("estimated", 1) })));
    expect(note()).toBeNull();
    expect(screen.getByText("실시간 위치가 없어 시간표로 추정하고 있어요.")).toBeInTheDocument();
  });

  it("leaves out the train number, saved points and update time", () => {
    const { container } = render(panel(journey({ point_count: 987 })));
    expect(container.textContent).not.toMatch(/2221|987|업데이트|갱신/);
  });

  it("sends one action, then stays locked until the ride changes", async () => {
    let finish!: () => void;
    vi.mocked(alightCurrentJourney).mockReturnValue(new Promise((resolve) => (finish = () => resolve({ ok: true }))));
    const { rerender } = render(panel());
    fireEvent.click(button("내렸어요"));
    fireEvent.click(button("내렸어요"));
    expect(alightCurrentJourney).toHaveBeenCalledTimes(1);
    expect(button("내렸어요")).toBeDisabled();
    expect(button("더 보기")).toBeDisabled();

    await act(async () => finish());
    expect(onRefresh).toHaveBeenCalledTimes(1);
    rerender(panel(journey({ train: train("arrived", 2) })));
    expect(button("내렸어요")).toBeDisabled(); // same ride: the server hasn't caught up yet
    rerender(panel(journey({ leg_idx: 1 })));
    expect(button("내렸어요")).toBeEnabled();
  });

  it("shows why an action failed and lets the rider try again", async () => {
    vi.mocked(alightCurrentJourney).mockRejectedValueOnce(new Error("지금은 내릴 수 없어요."));
    render(panel());
    fireEvent.click(button("내렸어요"));
    expect(await screen.findByRole("alert")).toHaveTextContent("지금은 내릴 수 없어요.");
    expect(button("내렸어요")).toBeEnabled();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("hands its scene to the map", () => {
    render(panel());
    expect(onScene).toHaveBeenLastCalledWith(rideScene(journey()));
  });
});

describe("rideScene", () => {
  it("follows one train over the covered and remaining track", () => {
    const scene = rideScene(journey());
    expect(scene.lines.map((line) => line.color)).toEqual(["#00A4E3", "passed"]);
    expect(scene.lines[0].path).toEqual(leg.shape);
    expect(scene.lines[1].path.at(-1)).toEqual(scene.trains[0].position);
    expect(scene.trains).toHaveLength(1);
    expect(scene.trains[0]).toMatchObject({ position: [37, 128], selected: true, label: null, color: "#00A4E3" });
    expect(scene.camera).toEqual({ mode: "follow", trainId: scene.trains[0].id });
    expect(scene.stops.map((stop) => [stop.name, stop.label, stop.color])).toEqual([
      ["상계", true, "passed"], ["노원", true, "passed"], ["창동", true, "#00A4E3"], ["동대문역사문화공원", true, "#00A4E3"],
    ]);
  });

  const before = ["별내별가람", "불암산"].map((name, i) => ({ name, lat: 37, lon: 125 + i }));
  const onItsWay = (stops_away: number, status: TrainApproach["status"], at = train("before_leg", null)) =>
    rideScene(journey({ train: at, approach: { stops_away, status, before } }));
  const pulsing = (scene: ReturnType<typeof rideScene>) => scene.stops.filter((stop) => stop.pulse).map((stop) => stop.name);

  it("shows the boarded train where the train list had it, with the station pulsing", () => {
    for (const [away, status] of [[2, "departed"], [1, "arrived"], [0, "approaching"]] as const) {
      const { trains: [car], camera, ...scene } = onItsWay(away, status);
      const [listed] = selectableTrains(leg, {
        covered: true, already_onboard: [], before, trains: [{ ...arrivingTrain, status, stations_away: away }],
      });
      expect(car).toMatchObject({ position: listed.position, heading: listed.heading });
      expect(car.position[1]).toBeLessThan(127);
      expect(camera).toEqual({ mode: "fit", points: [[37, 127], car.position], step: away });
      expect(pulsing({ ...scene, trains: [car], camera })).toEqual(["상계"]);
      expect(scene.lines[0].path[0]).toEqual([37, 125]);
    }
  });

  it("follows the train once it stands at boarding, keeping the key", () => {
    const arrived = onItsWay(0, "arrived", train("arrived", 0));
    expect(arrived.trains[0].position).toEqual([37, 127]);
    expect(arrived.camera.mode).toBe("follow");
    expect(pulsing(arrived)).toEqual([]);
    expect(arrived.key).toBe(onItsWay(2, "departed").key);
  });

  it("draws no train while nobody knows where it is", () => {
    for (const unknown of [null, train("before_leg", null)]) {
      const scene = rideScene(journey({ train: unknown }));
      expect(scene.trains).toEqual([]);
      expect(scene.camera).toEqual({ mode: "fit", points: leg.shape, step: null });
      expect(pulsing(scene)).toEqual(["상계"]);
    }
    // already on board when the server restarted
    expect(pulsing(rideScene(journey({ train: null, history_estimated: true })))).toEqual([]);
  });

  it("starts a ride without live data at boarding", () => {
    const scene = rideScene(journey({ train: null, tracking_mode: "timer" }));
    expect(scene.trains[0].position).toEqual([37, 127]);
    expect(scene.camera.mode).toBe("follow");
    expect(pulsing(scene)).toEqual([]);
  });

  it("keeps its key while the train moves and changes it with the ride", () => {
    const key = rideScene(journey()).key;
    expect(rideScene(journey({ train: train("arrived", 2) })).key).toBe(key);
    expect(rideScene(journey({ leg_idx: 1 })).key).not.toBe(key);
    expect(rideScene(journey({ journey_id: 2 })).key).not.toBe(key);
  });
});
