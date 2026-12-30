import { geometryForLiveLeg, pathLength, traveledPathForLiveTrain } from "./geometry";
import type { JourneyLegSnapshot, OnTrainJourney, TrainStatus } from "./types";

export interface Sign {
  prev: string | null;
  center: string;
  next: string | null;
  centerIndex: number;
}

/** The stop the train stands at or is heading to, with its neighbours. */
export function rideSign(leg: JourneyLegSnapshot, train: TrainStatus | null): Sign {
  const last = leg.stations.length - 1;
  const at = train?.station_index ?? 0;
  const left = train?.status === "departed" || train?.status === "estimated";
  const centerIndex = Math.max(Math.min(left ? at + 1 : at, last), 0);
  return {
    prev: leg.stations[centerIndex - 1]?.name ?? null,
    center: leg.stations[centerIndex]?.name ?? leg.start,
    next: leg.stations[centerIndex + 1]?.name ?? null,
    centerIndex,
  };
}

/** The chosen train has not left the boarding stop yet. */
export function isWaitingForTrain({ tracking_mode, train, history_estimated }: OnTrainJourney): boolean {
  if (tracking_mode !== "realtime") {
    return false;
  }
  if (!train) {
    return !history_estimated; // someone already on board is not waiting
  }
  return train.status === "before_leg"
    || (train.station_index === 0 && (train.status === "approaching" || train.status === "arrived"));
}

/** Scheduled ride time scaled by the share of the track still ahead. */
export function minutesLeft(leg: JourneyLegSnapshot, train: TrainStatus | null): number | null {
  if (!train || train.station_index === null) {
    return null;
  }
  const total = pathLength(geometryForLiveLeg(leg));
  const covered = total > 0 ? pathLength(traveledPathForLiveTrain(leg, train)) / total : 0;
  const minutes = leg.section_time * (1 - covered) / 60;
  return Math.max(Math.ceil(minutes - 0.01), 1); // the slack keeps an exact 15 from reading 16
}

export function isEstimated(journey: OnTrainJourney): boolean {
  return journey.tracking_mode === "timer";
}
