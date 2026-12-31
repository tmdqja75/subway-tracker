import { geometryForLiveLeg } from "./geometry";
import { getLineColor } from "./line-colors";
import type { Coordinate, LegStation } from "./types";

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
  camera: { mode: "fit"; points: Coordinate[] } | { mode: "follow"; trainId: string } | { mode: "city" };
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
