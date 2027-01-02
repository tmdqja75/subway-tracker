"use client";

import { useEffect, useMemo } from "react";

import { useLockedAction } from "../../hooks/use-locked-action";
import {
  alightCurrentJourney,
  cancelCurrentJourney,
  markCurrentJourneyMissed,
  stopAndSendCurrentJourney,
} from "../../lib/api";
import {
  geometryForLiveLeg,
  headingForLiveTrain,
  positionForLiveTrain,
  traveledPathForLiveTrain,
} from "../../lib/geometry";
import { getLineColor } from "../../lib/line-colors";
import { type MapScene, platformOverview } from "../../lib/map-scene";
import { isEstimated, isWaitingForTrain, minutesLeft, rideSign } from "../../lib/ride";
import { placeApproach, TIMETABLE_NOTE } from "../../lib/trains";
import type { Coordinate, OnTrainJourney, TrainStatus } from "../../lib/types";
import { ActionMenu, type ActionMenuItem } from "../ui/action-menu";
import { Button } from "../ui/button";
import { LineDiagram } from "../ui/line-diagram";
import { StationSign } from "../ui/station-sign";

const CAR = "ride";
const NEXT_STOPS = 3; // in view while nobody knows where the train is

/** The chosen train has yet to pull in, or hasn't been found. */
function isOnItsWay({ tracking_mode, train, approach }: OnTrainJourney): boolean {
  if (tracking_mode !== "realtime") {
    return false;
  }
  return approach
    ? approach.stops_away > 0 || approach.status !== "arrived"
    : !train || train.status === "before_leg";
}

function approachScene(journey: OnTrainJourney): Omit<MapScene, "key"> {
  const { leg, approach } = journey;
  const car = approach && placeApproach(leg, approach);
  const stops = leg.stations.map((stop): Coordinate => [stop.lat, stop.lon]);
  return {
    ...platformOverview(leg, approach?.before ?? [], isWaitingForTrain(journey)),
    trains: car ? [{ id: CAR, ...car, color: getLineColor(leg.line_key), label: null, selected: true, quiet: false }] : [],
    camera: {
      mode: "fit",
      points: car ? [stops[0], car.position] : stops.slice(0, NEXT_STOPS + 1),
      step: approach?.stops_away ?? null,
    },
  };
}

export function rideScene(journey: OnTrainJourney): MapScene {
  const { leg, train } = journey;
  // One key for the whole ride: a rider who moved the map keeps their view when the train pulls in.
  const key = `ride:${journey.journey_id}:${journey.leg_idx}`;
  if (isOnItsWay(journey)) {
    return { key, ...approachScene(journey) };
  }
  const color = getLineColor(leg.line_key);
  const { centerIndex } = rideSign(leg, train);
  const boarding = leg.stations[0];
  // Without a live position the ride starts at boarding.
  const at: TrainStatus = train ?? {
    train_no: "", station_name: "", updated_at: 0, station_index: 0, status: "arrived", lat: boarding.lat, lon: boarding.lon,
  };
  return {
    key,
    lines: [
      { id: "route", path: geometryForLiveLeg(leg), color },
      { id: "covered", path: traveledPathForLiveTrain(leg, train), color: "passed" },
    ],
    stops: leg.stations.map((stop, index) => ({
      id: String(stop.index),
      name: stop.name,
      position: [stop.lat, stop.lon],
      color: index < centerIndex ? "passed" : color,
      size: index === leg.stations.length - 1 ? "large" : "small",
      label: true,
    })),
    trains: [{
      id: CAR,
      position: positionForLiveTrain(leg, at),
      heading: headingForLiveTrain(leg, at) ?? 0,
      color,
      label: null,
      selected: true,
      quiet: false,
    }],
    camera: { mode: "follow", trainId: CAR },
  };
}

interface RidePanelProps {
  journey: OnTrainJourney;
  onRefresh: () => void;
  onScene: (scene: MapScene) => void;
  diagramOpen: boolean;
  onDiagramToggle: () => void;
}

export function RidePanel({ journey, onRefresh, onScene, diagramOpen, onDiagramToggle }: RidePanelProps) {
  const { leg, train } = journey;
  const { run, locked, error } = useLockedAction(`${journey.journey_id}:${journey.leg_idx}`);
  const scene = useMemo(() => rideScene(journey), [journey]);
  useEffect(() => onScene(scene), [onScene, scene]);

  const color = getLineColor(leg.line_key);
  const sign = rideSign(leg, train);
  const waiting = isWaitingForTrain(journey);
  const minutes = waiting ? null : minutesLeft(leg, train);
  const isLast = journey.leg_idx >= journey.leg_count - 1;

  const alight = () => void run(alightCurrentJourney, onRefresh);
  const menu: ActionMenuItem[] = [
    ...(waiting ? [{ label: "내렸어요", onSelect: alight }] : []),
    { label: "다른 열차를 탔어요", onSelect: () => void run(markCurrentJourneyMissed, onRefresh) },
    {
      label: "여기까지 저장하고 끝내기",
      confirm: { title: "지금까지의 기록을 저장하고 끝낼까요?", action: "저장하고 끝내기" },
      onSelect: () => void run(stopAndSendCurrentJourney, onRefresh),
    },
    {
      label: "여정 취소",
      danger: true,
      confirm: { title: "여정을 취소할까요?", action: "취소하기" },
      onSelect: () => void run(cancelCurrentJourney, onRefresh),
    },
  ];

  return (
    <section aria-label="타고 가는 중" className="panel panel--sign">
      {diagramOpen ? (
        <div className="ride-stops">
          <LineDiagram
            color={color}
            stations={leg.stations.map((stop, index) => ({
              name: stop.name,
              state: index < sign.centerIndex ? "passed" : index === sign.centerIndex ? "current" : "ahead",
            }))}
          />
        </div>
      ) : null}
      <StationSign {...sign} color={color} expanded={diagramOpen} onToggle={onDiagramToggle} />
      <div className="panel__body">
        <p className="panel__line" data-testid="ride-goal">
          {waiting ? <span>열차를 기다리는 중</span> : (
            <>
              <span><b>{leg.end}</b>{isLast ? "에서 내리기" : "에서 환승"}</span>
              {minutes === null ? null : <b>{minutes}분</b>}
            </>
          )}
        </p>
        {isEstimated(journey) ? (
          <p className="panel__note">실시간 위치가 없어 시간표로 추정하고 있어요.</p>
        ) : leg.timetable ? <p className="panel__note">{TIMETABLE_NOTE}</p> : null}
        {error ? <p className="panel__error" role="alert">{error}</p> : null}
        <div className="panel__actions">
          {waiting ? null : <Button disabled={locked} onClick={alight}>내렸어요</Button>}
          <ActionMenu disabled={locked} items={menu} />
        </div>
      </div>
    </section>
  );
}
