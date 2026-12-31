import { describe, expect, it } from "vitest";

import { activeJourneySnapshot } from "../test/fixtures";
import {
  geometryForLiveLeg,
  headingForLiveTrain,
  pathLength,
  positionForLiveTrain,
  traveledPathForLiveTrain,
} from "./geometry";
import type { Coordinate, JourneyLegSnapshot } from "./types";

describe("live leg geometry", () => {
  it("uses valid backend shape geometry first and falls back to finite station coordinates", () => {
    expect(geometryForLiveLeg(activeJourneySnapshot.leg)).toEqual(activeJourneySnapshot.leg.shape);
    expect(geometryForLiveLeg({ ...activeJourneySnapshot.leg, shape: [] })).toEqual([
      [37.4979, 127.0276],
      [37.5006, 127.0364],
    ]);
    expect(
      geometryForLiveLeg({
        ...activeJourneySnapshot.leg,
        shape: [[37.4979, 127.0276], [Number.NaN, 127.0364]],
        stations: [
          ...activeJourneySnapshot.leg.stations,
          { index: 2, name: "invalid", lat: Number.NaN, lon: 127.05 },
        ],
      }),
    ).toEqual([
      [37.4979, 127.0276],
      [37.5006, 127.0364],
    ]);
  });

  it("projects the coarse backend position along the actual curved station segment", () => {
    const curvedLeg: Pick<JourneyLegSnapshot, "shape" | "stations"> = {
      ...activeJourneySnapshot.leg,
      stations: [
        { index: 0, name: "출발", lat: 0, lon: 0 },
        { index: 1, name: "경유", lat: 0, lon: 10 },
        { index: 2, name: "도착", lat: 0, lon: 20 },
      ],
      shape: [[0, 0], [5, 5], [0, 10], [5, 15], [0, 20]] as Coordinate[],
    };

    expect(positionForLiveTrain(curvedLeg, {
      ...activeJourneySnapshot.train!,
      station_index: 1,
      status: "between",
      lat: 0,
      lon: 5,
    })).toEqual([5, 5]);
    expect(positionForLiveTrain(curvedLeg, {
      ...activeJourneySnapshot.train!,
      station_index: 1,
      status: "estimated",
      lat: 0,
      lon: 15,
    })).toEqual([5, 15]);
    expect(positionForLiveTrain({ ...curvedLeg, shape: [] }, {
      ...activeJourneySnapshot.train!,
      station_index: null,
      lat: 3,
      lon: 4,
    })).toEqual([3, 4]);
  });

  it("faces a train stopped at a station along the route shape, not the straight line to the next station", () => {
    const leg: Pick<JourneyLegSnapshot, "shape" | "stations"> = {
      ...activeJourneySnapshot.leg,
      stations: [
        { index: 0, name: "출발", lat: 0, lon: 0 },
        { index: 1, name: "정차", lat: 0, lon: 10 },
        { index: 2, name: "도착", lat: 0, lon: 20 },
      ],
      // Leaves station 1 heading due north, and reaches station 2 heading due south.
      shape: [[0, 0], [0, 5], [0, 10], [0, 10], [5, 10], [5, 20], [0, 20]] as Coordinate[],
    };
    const at = (station_index: number | null, status: string, lon: number) => ({
      ...activeJourneySnapshot.train!, station_index, status, lat: 0, lon,
    });

    // Duplicate [0, 10] is skipped; the old straight-line fallback gave 90.
    expect(headingForLiveTrain(leg, at(1, "arrived", 10))).toBeCloseTo(0, 5);
    expect(headingForLiveTrain(leg, at(1, "approaching", 10))).toBeCloseTo(0, 5);
    // Last station: the direction it arrived from (old fallback gave undefined -> north).
    expect(headingForLiveTrain(leg, at(2, "arrived", 20))).toBeCloseTo(180, 5);
    // "before_leg": backend reports station_index null at the leg's first station.
    expect(headingForLiveTrain(leg, at(null, "before_leg", 0))).toBeCloseTo(90, 5);
  });

  it("ends the traveled path at the train icon: moving, stopped, and not located", () => {
    const leg: Pick<JourneyLegSnapshot, "shape" | "stations"> = {
      ...activeJourneySnapshot.leg,
      stations: [
        { index: 0, name: "출발", lat: 0, lon: 0 },
        { index: 1, name: "정차", lat: 0, lon: 10 },
        { index: 2, name: "도착", lat: 0, lon: 20 },
      ],
      shape: [[0, 0], [5, 5], [0, 10], [5, 15], [0, 20]] as Coordinate[],
    };
    const train = (station_index: number | null, status: string, lat: number, lon: number) => ({
      ...activeJourneySnapshot.train!, station_index, status, lat, lon,
    });

    // Moving: shape points up to the segment start, then exactly the marker position.
    // A quarter of the way along station 1 -> 2 lands inside the first shape segment.
    const moving = train(2, "between", 0, 12.5);
    expect(traveledPathForLiveTrain(leg, moving)).toEqual([[0, 0], [5, 5], [0, 10], positionForLiveTrain(leg, moving)]);
    // Stopped at a station: shape up to that station (the marker sits on it).
    expect(traveledPathForLiveTrain(leg, train(1, "arrived", 0, 10))).toEqual([[0, 0], [5, 5], [0, 10], [0, 10]]);
    // Not located / before the boarding station.
    expect(traveledPathForLiveTrain(leg, train(null, "before_leg", 0, 0))).toEqual([]);
    expect(traveledPathForLiveTrain(leg, null)).toEqual([]);
    // No shape: falls back to station geometry and still ends at the marker.
    const noShape = { ...leg, shape: [] };
    expect(traveledPathForLiveTrain(noShape, train(2, "between", 0, 14))).toEqual([[0, 0], [0, 10], [0, 14]]);
  });

  it("keeps a locally interpolated first-segment train on the curved Tmap path", () => {
    const curvedLeg: Pick<JourneyLegSnapshot, "shape" | "stations"> = {
      ...activeJourneySnapshot.leg,
      stations: [
        { index: 0, name: "출발", lat: 0, lon: 0 },
        { index: 1, name: "도착", lat: 0, lon: 10 },
      ],
      shape: [[0, 0], [5, 5], [0, 10]] as Coordinate[],
    };

    expect(positionForLiveTrain(curvedLeg, {
      ...activeJourneySnapshot.train!,
      station_index: 0,
      status: "between",
      lat: 0,
      lon: 5,
    })).toEqual([5, 5]);
  });
});

describe("pathLength", () => {
  it("adds up the metres between points", () => {
    expect(pathLength([[0, 0], [0, 1], [1, 1]])).toBeCloseTo(2 * 111_195, -2);
  });

  it("is zero without a line", () => {
    expect(pathLength([])).toBe(0);
    expect(pathLength([[37, 127]])).toBe(0);
  });
});
