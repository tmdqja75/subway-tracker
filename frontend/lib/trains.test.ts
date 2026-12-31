import { describe, expect, it } from "vitest";

import { activeJourneySnapshot, arrivingTrain } from "../test/fixtures";
import { defaultTrain, earlierPath, selectableTrains } from "./trains";
import type { ArrivingTrain, Coordinate, CurrentArrivalsResponse, JourneyLegSnapshot, OnboardTrain } from "./types";

const leg: JourneyLegSnapshot = {
  ...activeJourneySnapshot.leg,
  stations: ["상계", "노원", "창동", "쌍문"].map((name, index) => ({ index, name, lat: 0, lon: index * 10 })),
  shape: [[0, 0], [5, 5], [0, 10], [0, 20], [0, 30]] as Coordinate[],
};
const before = [
  { name: "별내별가람", lat: 0, lon: -20 },
  { name: "불암산", lat: 0, lon: -10 },
];

function arriving(train_no: string, stations_away: number, status: ArrivingTrain["status"], more = {}): ArrivingTrain {
  return { ...arrivingTrain, train_no, terminus: "오이도", stations_away, status, ...more };
}

function onboard(train_no: string, station_index: number, status: OnboardTrain["status"], more = {}): OnboardTrain {
  return {
    train_no, line_name: "4호선", terminus: "오이도", direction_label: "오이도행",
    station_name: leg.stations[station_index].name, station_index, status, observed_at: 0,
    matches_direction: true, is_express: false, ...more,
  };
}

function list(trains: ArrivingTrain[], already_onboard: OnboardTrain[] = [], change: Partial<CurrentArrivalsResponse> = {}, on = leg) {
  return selectableTrains(on, { covered: true, trains, already_onboard, before, ...change });
}

describe("selectableTrains", () => {
  it("puts trains still to come first, then trains ahead, each nearest first", () => {
    const trains = list(
      [arriving("far", 2, "arrived"), arriving("near", 1, "departed"), arriving("mid", 1, "approaching")],
      [onboard("ahead2", 2, "arrived"), onboard("ahead1", 1, "approaching"), onboard("ahead0", 0, "departed")],
    );
    expect(trains.map((t) => t.trainNo)).toEqual(["near", "mid", "far", "ahead0", "ahead1", "ahead2"]);
    expect(trains.map((t) => t.ahead)).toEqual([false, false, false, true, true, true]);
    [-0.7, -1.3, -2, 0.3, 0.7, 2].forEach((track, i) => expect(trains[i].track).toBeCloseTo(track));
  });

  it("places a train between two stops halfway", () => {
    expect(list([], [onboard("1", 2, "between")])[0].track).toBe(1.5);
  });

  it("drops trains going the other way and repeats of the same train", () => {
    expect(list([arriving("x", 1, "arrived", { matches_direction: false })])).toEqual([]);
    expect(list([arriving("1", 1, "arrived")], [onboard("1", 2, "arrived")])).toHaveLength(1);
  });

  it.each<[string, () => ReturnType<typeof list>]>([
    ["도착", () => list([arriving("1", 0, "arrived")])],
    ["곧 도착", () => list([arriving("1", 0, "approaching")])],
    ["1정거장 전", () => list([arriving("1", 1, "departed")])],
    ["3정거장 전", () => list([arriving("1", 3, "arrived")])],
    ["상계 지남", () => list([], [onboard("1", 0, "departed")])],
    ["노원 도착", () => list([], [onboard("1", 1, "arrived")])],
    ["노원 지남", () => list([], [onboard("1", 2, "approaching")])],
    ["노원 지남", () => list([], [onboard("1", 2, "between")])],
  ])("says %s", (where, trains) => {
    expect(trains()[0].where).toBe(where);
  });

  it("names the destination, and the number only when two trains look the same", () => {
    const labels = (trains: ArrivingTrain[]) => list(trains).map((t) => t.label);
    expect(labels([arriving("4579", 1, "arrived"), arriving("4581", 2, "arrived")])).toEqual(["오이도행", "오이도행"]);
    expect(labels([arriving("4579", 1, "arrived", { is_express: true })])).toEqual(["오이도행 급행"]);
    expect(labels([arriving("4579", 1, "departed"), arriving("4581", 1, "arrived")])).toEqual([
      "오이도행 4579",
      "오이도행 4581",
    ]);
  });
});

describe("train positions", () => {
  it("follows the track after boarding", () => {
    const [train] = list([], [onboard("1", 1, "between")]);
    expect(train.position[0]).toBeCloseTo(5, 3);
    expect(train.position[1]).toBeCloseTo(5, 3);
  });

  it("runs straight between earlier stops before boarding, facing boarding", () => {
    const [train] = list([arriving("1", 1, "departed")]);
    expect(train.position).toEqual([0, expect.closeTo(-7)]);
    expect(train.heading).toBeCloseTo(90);
    expect(list([arriving("1", 2, "arrived")])[0]).toMatchObject({ position: [0, -20] });
  });

  it("follows Tmap's track between earlier stops where a saved route has it", () => {
    const track: Coordinate[] = [[0, -20], [5, -20], [5, -10], [0, -10]];
    const curved = [{ ...before[0], track }, before[1]];
    const [train] = list([arriving("1", 2, "departed")], [], { before: curved });
    // 0.3 of the way: on the detour, not on the straight line between the stops
    expect(train.position[0]).toBeCloseTo(5);
    expect(train.heading).toBeCloseTo(90, 0);
    expect(earlierPath(leg, curved)).toEqual([...track, [0, 0]]);
  });

  it("ignores a track that would skip over a stop without coordinates", () => {
    const track: Coordinate[] = [[0, -20], [5, -15]];
    const unknown = { name: "?", lat: null, lon: null };
    expect(earlierPath(leg, [{ ...before[0], track }, unknown])).toEqual([[0, -20], [0, 0]]);
  });

  it("falls back to straight lines between stations without a track shape", () => {
    const [train] = list([], [onboard("1", 1, "between")], {}, { ...leg, shape: [] });
    expect(train.position).toEqual([0, 5]);
    expect(train.heading).toBeCloseTo(90);
  });

  it("bridges earlier stops that have no coordinates", () => {
    const unknown = { name: "불암산", lat: null, lon: null };
    expect(list([arriving("1", 1, "arrived")], [], { before: [before[0], unknown] })[0].position).toEqual([0, -10]);
    // nothing known that far back: hold at the farthest known stop
    expect(list([arriving("1", 2, "arrived")], [], { before: [unknown, before[1]] })[0].position).toEqual([0, -10]);
    expect(list([arriving("1", 1, "arrived")], [], { before: [unknown, unknown] })[0].position).toEqual([0, 0]);
    expect(list([arriving("1", 1, "arrived")], [], { before: [] })[0].position).toEqual([0, 0]);
  });
});

describe("defaultTrain", () => {
  it("is the first train, preferring one that has not left", () => {
    const trains = list([arriving("coming", 3, "arrived")], [onboard("ahead", 0, "departed")]);
    expect(defaultTrain(trains, false)?.trainNo).toBe("coming");
    expect(defaultTrain(list([], [onboard("ahead", 0, "departed")]), false)?.trainNo).toBe("ahead");
    expect(defaultTrain([], false)).toBeNull();
  });

  it("is never a scheduled train that has already left", () => {
    const gone = onboard("ahead", 0, "departed");
    expect(defaultTrain(list([], [gone]), true)).toBeNull();
    expect(defaultTrain(list([arriving("coming", 3, "arrived")], [gone]), true)?.trainNo).toBe("coming");
  });
});

describe("earlierPath", () => {
  it("draws the known earlier stops up to boarding", () => {
    expect(earlierPath(leg, [...before, { name: "?", lat: null, lon: null }])).toEqual([[0, -20], [0, -10], [0, 0]]);
  });
});
