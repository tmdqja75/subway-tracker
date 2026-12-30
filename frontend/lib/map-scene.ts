import type { Coordinate } from "./types";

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
