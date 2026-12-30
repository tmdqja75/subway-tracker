import { describe, expect, it } from "vitest";

import { activeJourneySnapshot } from "../test/fixtures";
import { isEstimated, isWaitingForTrain, minutesLeft, rideSign } from "./ride";
import type { Coordinate, JourneyLegSnapshot, OnTrainJourney, TrainStatus } from "./types";

const leg: JourneyLegSnapshot = {
  ...activeJourneySnapshot.leg,
  section_time: 1_200,
  stations: ["가", "나", "다", "라", "마"].map((name, index) => ({ index, name, lat: 0, lon: index })),
  shape: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]] as Coordinate[],
};

function train(status: string, index: number | null, lon = index ?? 0): TrainStatus {
  return { ...activeJourneySnapshot.train, status, station_index: index, lat: 0, lon };
}

function journey(change: Partial<OnTrainJourney>): OnTrainJourney {
  return { ...activeJourneySnapshot, leg, ...change } as OnTrainJourney;
}

describe("rideSign", () => {
  it.each<[string, number | null, string]>([
    ["arrived", 2, "다"],
    ["approaching", 2, "다"],
    ["departed", 2, "라"],
    ["estimated", 2, "라"],
    ["departed", 4, "마"],
    ["between", 2, "다"],
    ["before_leg", null, "가"],
  ])("%s at %s shows %s", (status, index, center) => {
    expect(rideSign(leg, train(status, index)).center).toBe(center);
  });

  it("shows boarding with no train", () => {
    expect(rideSign(leg, null)).toEqual({ prev: null, center: "가", next: "나", centerIndex: 0 });
  });

  it("has nothing after the last stop", () => {
    expect(rideSign(leg, train("arrived", 4))).toEqual({ prev: "라", center: "마", next: null, centerIndex: 4 });
  });
});

describe("isWaitingForTrain", () => {
  it.each<[string, Partial<OnTrainJourney>, boolean]>([
    ["the train is missing", { train: null }, true],
    ["the train is before boarding", { train: train("before_leg", null) }, true],
    ["the train is entering the platform", { train: train("approaching", 0) }, true],
    ["the train stands at the platform", { train: train("arrived", 0) }, true],
    ["the train has left", { train: train("departed", 0) }, false],
    ["the train is at a later stop", { train: train("arrived", 1) }, false],
    ["the ride follows the schedule", { train: null, tracking_mode: "timer" }, false],
    ["the rider was already on board", { train: null, history_estimated: true }, false],
  ])("when %s", (_name, change, expected) => {
    expect(isWaitingForTrain(journey(change))).toBe(expected);
  });
});

describe("minutesLeft", () => {
  it("scales the scheduled time by the track still ahead", () => {
    expect(minutesLeft(leg, train("arrived", 1))).toBe(15);
  });

  it("rounds up and never drops below one", () => {
    expect(minutesLeft(leg, train("departed", 1, 1.1))).toBe(15); // 14.5
    expect(minutesLeft(leg, train("arrived", 4))).toBe(1);
  });

  it("is unknown until the train is on this route", () => {
    expect(minutesLeft(leg, null)).toBeNull();
    expect(minutesLeft(leg, train("before_leg", null))).toBeNull();
  });
});

it("a ride is estimated only when it follows the schedule", () => {
  expect(isEstimated(journey({ tracking_mode: "timer" }))).toBe(true);
  expect(isEstimated(journey({ tracking_mode: "realtime" }))).toBe(false);
});
