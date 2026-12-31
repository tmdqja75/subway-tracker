"use client";

import { useEffect, useMemo, useState } from "react";

import { riderMessage, useLockedAction } from "../../hooks/use-locked-action";
import { ApiError, boardCurrentJourney, cancelCurrentJourney, getCurrentArrivals } from "../../lib/api";
import { geometryForLiveLeg } from "../../lib/geometry";
import { getLineColor } from "../../lib/line-colors";
import type { MapScene } from "../../lib/map-scene";
import { defaultTrain, earlierPath, selectableTrains, type SelectableTrain, TIMETABLE_NOTE } from "../../lib/trains";
import type {
  ActiveJourneySnapshot,
  Coordinate,
  CurrentArrivalsResponse,
  EarlierStop,
  JourneyLegSnapshot,
} from "../../lib/types";
import { ActionMenu } from "../ui/action-menu";
import { Button } from "../ui/button";
import { type DiagramStation, LineDiagram } from "../ui/line-diagram";
import { StationSign } from "../ui/station-sign";

const POLL_MS = 15_000;
const NEARBY_STOPS = 3;
const TRAIN_GONE = "그 열차는 이제 탈 수 없어요. 다른 열차를 골라 주세요.";

export function pickTrainScene(
  leg: JourneyLegSnapshot,
  trains: SelectableTrain[],
  selectedNo: string | null,
  before: EarlierStop[],
): MapScene {
  const color = getLineColor(leg.line_key);
  const stops = leg.stations.map((stop) => ({ name: stop.name, position: [stop.lat, stop.lon] as Coordinate }));
  const shown = trains.filter((train) => train.trainNo === selectedNo || Math.abs(train.track) <= NEARBY_STOPS);
  return {
    // Trains move and come and go without moving the camera; the first list does.
    key: `pick:${leg.start}:${leg.end}${trains.length ? "" : ":empty"}`,
    lines: [
      { id: "before", path: earlierPath(leg, before), color },
      { id: "route", path: geometryForLiveLeg(leg), color },
    ],
    stops: [
      ...before.flatMap((stop, index) => stop.lat === null || stop.lon === null ? [] : [{
        id: `before-${index - before.length}`,
        name: stop.name,
        position: [stop.lat, stop.lon] as Coordinate,
        color,
        size: "small" as const,
        label: false,
      }]),
      ...stops.map((stop, index) => ({
        ...stop, id: String(index), color, size: index === 0 ? "large" as const : "small" as const, label: index === 0,
      })),
    ],
    trains: trains.map((train) => ({
      id: train.trainNo,
      position: train.position,
      heading: train.heading,
      color,
      label: train.label,
      selected: train.trainNo === selectedNo,
      quiet: train.ahead,
    })),
    camera: {
      mode: "fit",
      points: trains.length
        ? [stops[0].position, ...shown.map((train) => train.position)]
        : stops.slice(0, NEARBY_STOPS + 1).map((stop) => stop.position),
    },
  };
}

/** `undefined` until the first answer, `null` while the feed is down. */
type Arrivals = CurrentArrivalsResponse | null | undefined;

interface PickTrainPanelProps {
  journey: Extract<ActiveJourneySnapshot, { state: "awaiting_board" }>;
  onRefresh: () => void;
  onScene: (scene: MapScene) => void;
  /** The last train tapped on the map; `at` makes a second tap on the same one count. */
  tappedTrain: { id: string; at: number } | null;
  diagramOpen: boolean;
  onDiagramToggle: () => void;
}

export function PickTrainPanel({
  journey, onRefresh, onScene, tappedTrain, diagramOpen, onDiagramToggle,
}: PickTrainPanelProps) {
  const { leg } = journey;
  const ride = `${journey.journey_id}:${journey.leg_idx}`;
  const [arrivals, setArrivals] = useState<Arrivals>(undefined);
  const [selectedNo, setSelectedNo] = useState<string | null>(null);
  const [asked, setAsked] = useState(0); // goes up to ask for a fresh list now
  const { run, locked, error } = useLockedAction(ride);

  useEffect(() => {
    if (!leg.covered) {
      return;
    }
    let controller: AbortController;
    let timer: number | undefined;
    const load = async () => {
      window.clearTimeout(timer);
      controller?.abort(); // an older answer must never replace a newer one
      const mine = controller = new AbortController();
      const answer = await getCurrentArrivals(mine.signal).catch(() => null);
      if (!mine.signal.aborted) {
        setArrivals(answer);
        timer = window.setTimeout(load, POLL_MS);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void load();
      }
    };
    void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [ride, leg.covered, asked]);

  useEffect(() => {
    if (tappedTrain) {
      setSelectedNo(tappedTrain.id);
    }
  }, [tappedTrain]);

  const trains = useMemo(() => (arrivals ? selectableTrains(leg, arrivals) : []), [leg, arrivals]);
  const before = arrivals?.before ?? [];
  const train = trains.find((other) => other.trainNo === selectedNo) ?? defaultTrain(trains, leg.timetable);

  // Hold on to the train first offered: once it leaves the platform with the
  // rider on it, the button must not switch to the next one.
  useEffect(() => {
    if (train) {
      setSelectedNo(train.trainNo);
    }
  }, [train]);

  const scene = useMemo(
    () => pickTrainScene(leg, trains, train?.trainNo ?? null, arrivals?.before ?? []),
    [leg, trains, train, arrivals],
  );
  useEffect(() => onScene(scene), [onScene, scene]);

  const board = (trainNo: string | null, retroactive: boolean) => void run(
    (signal) => boardCurrentJourney(trainNo, retroactive, signal),
    onRefresh,
    (reason) => {
      if (trainNo && reason instanceof ApiError && reason.status === 409) {
        setAsked((count) => count + 1);
        return TRAIN_GONE;
      }
      return riderMessage(reason);
    },
  );

  const color = getLineColor(leg.line_key);
  const loading = leg.covered && arrivals === undefined;
  const reach = Math.max(NEARBY_STOPS, ...trains.map((other) => Math.ceil(-other.track)));
  const diagram: DiagramStation[] = [
    ...before.slice(-reach).map((stop) => ({ name: stop.name, state: "ahead" as const })),
    ...leg.stations.map((stop, index) => ({ name: stop.name, state: index === 0 ? "current" as const : "ahead" as const })),
  ];

  return (
    <section aria-label="열차 고르기" className="panel panel--sign">
      {diagramOpen ? (
        <div className="pick-stops">
          <LineDiagram
            color={color}
            onSelect={(trainNo) => {
              setSelectedNo(trainNo);
              onDiagramToggle();
            }}
            selected={train?.trainNo}
            stations={diagram}
            trains={trains}
          />
        </div>
      ) : null}
      <StationSign
        center={leg.start}
        color={color}
        expanded={diagramOpen}
        next={leg.stations[1]?.name ?? null}
        onToggle={onDiagramToggle}
        prev={before.at(-1)?.name ?? null}
      />
      <div className="panel__body">
        <p className="panel__line" data-testid="chosen-train">
          {train ? (
            <>
              <b>{train.label}</b>
              <span>{train.where}</span>
            </>
          ) : (
            <span>
              {loading ? "열차를 찾는 중"
                : !leg.covered ? "열차 위치가 나오지 않는 노선이에요."
                : leg.timetable && arrivals ? "시간표에 곧 올 열차가 없어요."
                : "지금은 열차 위치를 알 수 없어요."}
            </span>
          )}
        </p>
        {leg.timetable && train ? <p className="panel__note">{TIMETABLE_NOTE}</p> : null}
        {error ? <p className="panel__error" role="alert">{error}</p> : null}
        <div className="panel__actions">
          {train || loading ? (
            <Button disabled={locked || !train} onClick={() => train && board(train.trainNo, train.ahead)}>
              이 열차 타기
            </Button>
          ) : <Button disabled={locked} onClick={() => board(null, false)}>탑승</Button>}
          <ActionMenu
            disabled={locked}
            items={[
              ...(leg.timetable && train ? [{ label: "열차 없이 탑승", onSelect: () => board(null, false) }] : []),
              {
                label: "여정 취소",
                danger: true,
                confirm: { title: "여정을 취소할까요?", action: "취소하기" },
                onSelect: () => void run(cancelCurrentJourney, onRefresh),
              },
            ]}
          />
        </div>
      </div>
    </section>
  );
}
