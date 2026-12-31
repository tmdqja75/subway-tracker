import type { Coordinate, JourneyLegSnapshot, TrainStatus } from "./types";

function isFiniteCoordinate(point: unknown): point is Coordinate {
  return Array.isArray(point)
    && point.length >= 2
    && Number.isFinite(point[0])
    && Number.isFinite(point[1]);
}

/** Uses valid Tmap route geometry when present, with station coordinates as a safe fallback. */
export function geometryForLiveLeg(leg: Pick<JourneyLegSnapshot, "shape" | "stations">): Coordinate[] {
  const shape = leg.shape.filter(isFiniteCoordinate);
  if (shape.length >= 2) {
    return shape;
  }

  return leg.stations
    .filter((station) => Number.isFinite(station.lat) && Number.isFinite(station.lon))
    .map((station) => [station.lat, station.lon] as Coordinate);
}

function distanceMeters(a: Coordinate, b: Coordinate): number {
  const earthRadiusMeters = 6_371_000;
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = toRadians(b[0] - a[0]);
  const dLon = toRadians(b[1] - a[1]);
  const lat1 = toRadians(a[0]);
  const lat2 = toRadians(b[0]);
  const chord = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusMeters * Math.atan2(Math.sqrt(chord), Math.sqrt(1 - chord));
}

function closestShapeIndex(geometry: Coordinate[], station: Coordinate, fromIndex = 0): number {
  let closestIndex = fromIndex;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (let index = fromIndex; index < geometry.length; index += 1) {
    const point = geometry[index];
    const distance = (point[0] - station[0]) ** 2 + (point[1] - station[1]) ** 2;
    if (distance < closestDistance) {
      closestDistance = distance;
      closestIndex = index;
    }
  }
  return closestIndex;
}

/** Bearing in degrees clockwise from north — matches the icon's default up-facing orientation. */
export function bearingDegrees(from: Coordinate, to: Coordinate): number {
  const lat1 = from[0] * Math.PI / 180;
  const lat2 = to[0] * Math.PI / 180;
  const dLon = (to[1] - from[1]) * Math.PI / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

/** Point along the polyline at `fraction`, plus the local tangent heading of the segment it lands on. */
export function pointAndHeadingAtDistanceFraction(
  geometry: Coordinate[],
  fraction: number,
): { position: Coordinate; heading: number | undefined; segmentIndex: number } {
  const lengths = geometry.slice(1).map((point, index) => distanceMeters(geometry[index], point));
  const totalLength = lengths.reduce((total, length) => total + length, 0);
  if (totalLength <= 0) {
    return { position: geometry[0], heading: undefined, segmentIndex: 0 };
  }

  const targetDistance = totalLength * Math.min(Math.max(fraction, 0), 1);
  let traversed = 0;
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index];
    if (traversed + length >= targetDistance) {
      const segmentFraction = length === 0 ? 0 : (targetDistance - traversed) / length;
      const start = geometry[index];
      const end = geometry[index + 1];
      const position: Coordinate = [
        start[0] + (end[0] - start[0]) * segmentFraction,
        start[1] + (end[1] - start[1]) * segmentFraction,
      ];
      return { position, heading: length === 0 ? undefined : bearingDegrees(start, end), segmentIndex: index };
    }
    traversed += length;
  }
  const position = geometry[geometry.length - 1];
  const previous = geometry[geometry.length - 2];
  return {
    position,
    heading: previous ? bearingDegrees(previous, position) : undefined,
    segmentIndex: geometry.length - 2,
  };
}

/**
 * Seoul's feed reports station-relative state, while the backend provides a
 * coarse straight-line interpolation. Reproject that progress over Tmap's
 * route shape so the marker follows the visible rail curve without implying
 * GPS-level accuracy. Heading is read from the same shape segment so the
 * train's facing always matches the curve it's drawn on, not the straight
 * line between the (potentially far apart) station nodes.
 */
function resolveLiveTrainPlacement(
  leg: Pick<JourneyLegSnapshot, "shape" | "stations">,
  train: TrainStatus,
): { position: Coordinate; heading: number | undefined; shapeIndex: number } | null {
  if (!Number.isFinite(train.lat) || !Number.isFinite(train.lon) || train.station_index === null) {
    return null;
  }

  const startStationIndex = train.status === "between"
    // Older local snapshots labelled a first-segment interpolation as
    // "between" while retaining index 0. Clamp that legacy form to the
    // first actual segment rather than reverting to the straight-line point.
    ? Math.max(train.station_index - 1, 0)
    : train.status === "departed" || train.status === "estimated"
      ? train.station_index
      : null;
  if (startStationIndex === null || startStationIndex < 0 || startStationIndex >= leg.stations.length - 1) {
    return null;
  }

  const geometry = leg.shape.filter(isFiniteCoordinate);
  if (geometry.length < 2) {
    return null;
  }

  const startStation = leg.stations[startStationIndex];
  const endStation = leg.stations[startStationIndex + 1];
  const start: Coordinate = [startStation.lat, startStation.lon];
  const end: Coordinate = [endStation.lat, endStation.lon];
  const segmentLat = end[0] - start[0];
  const segmentLon = end[1] - start[1];
  const segmentLengthSquared = segmentLat ** 2 + segmentLon ** 2;
  if (segmentLengthSquared === 0) {
    return null;
  }

  const progress = ((train.lat - start[0]) * segmentLat + (train.lon - start[1]) * segmentLon) / segmentLengthSquared;
  const shapeStartIndex = closestShapeIndex(geometry, start);
  const shapeEndIndex = closestShapeIndex(geometry, end, shapeStartIndex);
  if (shapeEndIndex <= shapeStartIndex) {
    return null;
  }
  const { position, heading, segmentIndex } = pointAndHeadingAtDistanceFraction(
    geometry.slice(shapeStartIndex, shapeEndIndex + 1),
    progress,
  );
  return { position, heading, shapeIndex: shapeStartIndex + segmentIndex };
}

export function positionForLiveTrain(
  leg: Pick<JourneyLegSnapshot, "shape" | "stations">,
  train: TrainStatus,
): Coordinate {
  return resolveLiveTrainPlacement(leg, train)?.position ?? [train.lat, train.lon];
}

/**
 * A train sitting exactly on a station node (e.g. "arrived") has no shape
 * segment to project onto, so resolveLiveTrainPlacement reports no heading.
 * Face it along the route's own tangent at that station: the path leaving
 * it, or at the last station the path arriving into it. A null
 * station_index (the "before_leg" status, before the feed has located the
 * train) is reported with the leg's first station as its position, so
 * treat it as index 0.
 */
export function headingForLiveTrain(
  leg: Pick<JourneyLegSnapshot, "shape" | "stations">,
  train: TrainStatus,
): number | undefined {
  const heading = resolveLiveTrainPlacement(leg, train)?.heading;
  if (heading !== undefined) {
    return heading;
  }
  const stationIndex = train.station_index ?? 0;
  const station = leg.stations[stationIndex];
  if (!station) {
    return undefined;
  }
  const geometry = geometryForLiveLeg(leg);
  if (geometry.length === 0) {
    return undefined;
  }
  const index = closestShapeIndex(geometry, [station.lat, station.lon]);
  const here = geometry[index];
  const differs = (point: Coordinate) => point[0] !== here[0] || point[1] !== here[1];
  const next = geometry.slice(index + 1).find(differs);
  if (next) {
    return bearingDegrees(here, next);
  }
  const previous = geometry.slice(0, index).reverse().find(differs);
  return previous ? bearingDegrees(previous, here) : undefined;
}

export function hasTrainPosition(train: TrainStatus | null): train is TrainStatus {
  return train !== null && Number.isFinite(train.lat) && Number.isFinite(train.lon);
}

/**
 * The part of the route already covered: route points from the leg start up
 * to wherever the train marker is drawn, ending exactly on the marker. Empty
 * while the train isn't located on this leg yet.
 */
export function traveledPathForLiveTrain(
  leg: Pick<JourneyLegSnapshot, "shape" | "stations">,
  train: TrainStatus | null,
): Coordinate[] {
  if (!hasTrainPosition(train) || train.station_index === null) {
    return [];
  }
  const geometry = geometryForLiveLeg(leg);
  const placement = resolveLiveTrainPlacement(leg, train);
  let anchorIndex = placement?.shapeIndex;
  if (anchorIndex === undefined) {
    // "between" reports the next station; the train has only passed the one before it.
    const anchorStation = leg.stations[train.status === "between" ? train.station_index - 1 : train.station_index];
    if (!anchorStation) {
      return [];
    }
    anchorIndex = closestShapeIndex(geometry, [anchorStation.lat, anchorStation.lon]);
  }
  return [...geometry.slice(0, anchorIndex + 1), placement?.position ?? [train.lat, train.lon]];
}

/** Metres along a line. */
export function pathLength(path: Coordinate[]): number {
  return path.slice(1).reduce((total, point, index) => total + distanceMeters(path[index], point), 0);
}
