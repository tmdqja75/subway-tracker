import { geometryForLiveLeg } from "./geometry";
import { getLineColor } from "./line-colors";
import { earlierPath } from "./trains";
import type { Coordinate, EarlierStop, JourneyLegSnapshot, LegStation } from "./types";

/** Everything a screen wants on the map, as plain data. Panels build it; components/map draws it. */
export interface MapScene {
  /** The camera moves to a new view only when this changes. */
  key: string;
  /** Later lines are drawn over earlier ones. "passed" is track already covered; it and "ink" follow the theme. */
  lines: { id: string; path: Coordinate[]; color: string | "passed" }[];
  stops: {
    id: string;
    name: string;
    position: Coordinate;
    color: string | "passed" | "ink";
    size: "small" | "large";
    label: boolean;
    /** Where the rider is standing. */
    pulse?: boolean;
  }[];
  trains: {
    id: string;
    position: Coordinate;
    /** Degrees clockwise from north. */
    heading: number;
    color: string;
    label: string | null;
    selected: boolean;
    quiet: boolean;
  }[];
  /** A new `step` frames the points again, unless the rider has moved the map. */
  camera: { mode: "fit"; points: Coordinate[]; step?: number | null } | { mode: "follow"; trainId: string } | { mode: "city" };
}

/** The track to and from the boarding stop, which pulses while the rider waits there. */
export function platformOverview(leg: JourneyLegSnapshot, before: EarlierStop[], waiting = true): Pick<MapScene, "lines" | "stops"> {
  const color = getLineColor(leg.line_key);
  return {
    lines: [
      { id: "before", path: earlierPath(leg, before), color },
      { id: "route", path: geometryForLiveLeg(leg), color },
    ],
    stops: [
      ...before.flatMap((stop, index): MapScene["stops"] => stop.lat === null || stop.lon === null ? [] : [{
        id: `before-${index - before.length}`, name: stop.name, position: [stop.lat, stop.lon], color, size: "small", label: false,
      }]),
      ...leg.stations.map((stop, index): MapScene["stops"][number] => ({
        id: String(index), name: stop.name, position: [stop.lat, stop.lon], color,
        size: index === 0 ? "large" : "small", label: index === 0, pulse: waiting && index === 0,
      })),
    ],
  };
}

interface OverviewLeg {
  line_key: string | null;
  stations: LegStation[];
  shape: Coordinate[];
}

/** A whole trip in its line colors, with only its two ends named. */
export function tripOverview(legs: OverviewLeg[]): Pick<MapScene, "lines" | "stops" | "trains" | "camera"> {
  const lines = legs.map((leg, index) => ({
    id: String(index), path: geometryForLiveLeg(leg), color: getLineColor(leg.line_key),
  }));
  const stop = (id: string, at: LegStation | undefined, end: boolean): MapScene["stops"] => at ? [{
    id, name: at.name, position: [at.lat, at.lon], color: "ink", size: end ? "large" : "small", label: end,
  }] : [];
  return {
    lines,
    stops: [
      ...legs.flatMap((leg, index) => stop(String(index), leg.stations[0], index === 0)),
      ...stop("end", legs.at(-1)?.stations.at(-1), true),
    ],
    trains: [],
    camera: { mode: "fit", points: lines.flatMap((line) => line.path) },
  };
}
