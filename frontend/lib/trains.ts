import { bearingDegrees, headingForLiveTrain, positionForLiveTrain } from "./geometry";
import type {
  ArrivingTrain,
  Coordinate,
  CurrentArrivalsResponse,
  EarlierStop,
  JourneyLegSnapshot,
  OnboardTrain,
  OnboardTrainStatus,
} from "./types";

export interface SelectableTrain {
  trainNo: string;
  /** Destination, plus 급행 and the train number when needed to tell trains apart. */
  label: string;
  where: string;
  /** Already past the boarding stop. */
  ahead: boolean;
  express: boolean;
  /** Position in stops from boarding: negative before it, positive after. */
  track: number;
  position: Coordinate;
  heading: number;
}

type Placed = Pick<SelectableTrain, "position" | "heading">;

// The feed only says which stop a train is near; these put it visibly before or after.
const STATUS_OFFSET: Record<OnboardTrainStatus, number> = { approaching: -0.3, arrived: 0, departed: 0.3, between: -0.5 };

function boardingPoint(leg: JourneyLegSnapshot): Coordinate {
  return [leg.stations[0].lat, leg.stations[0].lon];
}

function knownStops(before: EarlierStop[]): Array<{ track: number; point: Coordinate }> {
  return before.flatMap((stop, index) =>
    stop.lat === null || stop.lon === null
      ? []
      : [{ track: index - before.length, point: [stop.lat, stop.lon] as Coordinate }]);
}

/** Straight line through the earlier stops, ending at boarding. */
export function earlierPath(leg: JourneyLegSnapshot, before: EarlierStop[]): Coordinate[] {
  return [...knownStops(before).map((stop) => stop.point), boardingPoint(leg)];
}

function lerp(a: Coordinate, b: Coordinate, f: number): Coordinate {
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

function placeOnLeg(leg: JourneyLegSnapshot, track: number): Placed {
  const index = Math.min(Math.floor(track), leg.stations.length - 1);
  const from = leg.stations[index];
  const to = leg.stations[index + 1] ?? from;
  const [lat, lon] = lerp([from.lat, from.lon], [to.lat, to.lon], track - index);
  // Same path as a ridden train, so a car does not jump sideways once boarded.
  const train = {
    train_no: "", station_name: "", updated_at: 0,
    station_index: index, status: track === index ? "arrived" : "departed", lat, lon,
  };
  return { position: positionForLiveTrain(leg, train), heading: headingForLiveTrain(leg, train) ?? 0 };
}

function placeBeforeLeg(leg: JourneyLegSnapshot, before: EarlierStop[], track: number): Placed {
  const stops = [...knownStops(before), { track: 0, point: boardingPoint(leg) }];
  const next = stops.findIndex((stop) => stop.track > track);
  const to = stops[next];
  const from = stops[next - 1] ?? to;
  const f = from === to ? 0 : (track - from.track) / (to.track - from.track);
  // Held at the farthest known stop: face the one after it.
  const facing = from === to ? stops[next + 1] : to;
  return {
    position: lerp(from.point, to.point, f),
    heading: facing ? bearingDegrees(from.point, facing.point) : placeOnLeg(leg, 0).heading,
  };
}

function whereApproaching(train: ArrivingTrain): string {
  if (train.stations_away) {
    return `${train.stations_away}정거장 전`;
  }
  return train.status === "arrived" ? "도착" : "곧 도착";
}

function whereAhead(leg: JourneyLegSnapshot, train: OnboardTrain): string {
  const reached = train.status === "approaching" || train.status === "between"
    ? train.station_index - 1
    : train.station_index;
  const name = leg.stations[Math.max(reached, 0)]?.name ?? train.station_name;
  return `${name} ${train.status === "arrived" ? "도착" : "지남"}`;
}

/** Every train the rider could be taking: those still to come, then those just gone. */
export function selectableTrains(leg: JourneyLegSnapshot, arrivals: CurrentArrivalsResponse): SelectableTrain[] {
  if (leg.stations.length === 0) {
    return [];
  }
  const build = (train: ArrivingTrain | OnboardTrain, track: number, ahead: boolean, where: string): SelectableTrain => ({
    trainNo: train.train_no,
    label: `${train.terminus}행${train.is_express ? " 급행" : ""}`,
    where,
    ahead,
    express: train.is_express,
    track,
    ...(track < 0 ? placeBeforeLeg(leg, arrivals.before, track) : placeOnLeg(leg, track)),
  });

  const coming = arrivals.trains
    .filter((train) => train.matches_direction)
    .map((train) =>
      build(train, STATUS_OFFSET[train.status] - (train.stations_away ?? 0), false, whereApproaching(train)))
    .sort((a, b) => b.track - a.track);
  const gone = arrivals.already_onboard
    // On the loop line a train can be both far behind and far ahead.
    .filter((train) => train.matches_direction && !coming.some((other) => other.trainNo === train.train_no))
    .map((train) => build(train, train.station_index + STATUS_OFFSET[train.status], true, whereAhead(leg, train)))
    .sort((a, b) => a.track - b.track);

  const trains = [...coming, ...gone];
  const looks = (train: SelectableTrain) => `${train.label}|${train.where}`;
  return trains.map((train) =>
    trains.some((other) => other !== train && looks(other) === looks(train))
      ? { ...train, label: `${train.label} ${train.trainNo}` }
      : train);
}

export function defaultTrain(trains: SelectableTrain[]): SelectableTrain | null {
  return trains[0] ?? null;
}
