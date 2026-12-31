"use client";

import { useEffect, useMemo, useState } from "react";

import { useLockedAction } from "../../hooks/use-locked-action";
import {
  commitCurrentJourneyTimeline,
  dismissCurrentJourney,
  getCurrentJourneyPoints,
  retryCurrentJourneyPush,
} from "../../lib/api";
import { type MapScene, tripOverview } from "../../lib/map-scene";
import type { ActiveJourneySnapshot, Coordinate, TrackPoint } from "../../lib/types";
import { Button } from "../ui/button";

export type FinishedJourney = Extract<ActiveJourneySnapshot, { state: "pushing" | "completed" | "push_failed" }>;

/** The whole trip, or only the recorded `points` when the rider stopped early. */
export function finishedScene(journey: FinishedJourney, points: TrackPoint[] | null): MapScene {
  const key = `finished:${journey.journey_id}`;
  const { legs } = journey.trip;
  if (!journey.ended_early) {
    return { key, ...tripOverview(legs) };
  }
  const path = (points ?? []).map(({ lat, lon }): Coordinate => [lat, lon]);
  const start = legs[0]?.stations[0];
  return {
    key: path.length ? key : `${key}:empty`,
    lines: path.length ? [{ id: "recorded", path, color: "ink" }] : [],
    stops: [],
    trains: [],
    camera: path.length || !start
      ? { mode: "fit", points: path }
      : { mode: "fit", points: [[start.lat, start.lon]] },
  };
}

interface FinishedPanelProps {
  journey: FinishedJourney;
  onRefresh: () => void;
  onScene: (scene: MapScene) => void;
  onLater: () => void;
}

export function FinishedPanel({ journey, onRefresh, onScene, onLater }: FinishedPanelProps) {
  const { journey_id: id, ended_early: endedEarly, state } = journey;
  const [points, setPoints] = useState<TrackPoint[] | null>(null);
  const [mergedId, setMergedId] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const merged = journey.merged || mergedId === id;
  const { run, locked, succeeded, error } = useLockedAction(`${id}:${state}:${merged}:${attempt}`);

  useEffect(() => {
    if (!endedEarly) {
      return;
    }
    const controller = new AbortController();
    getCurrentJourneyPoints(controller.signal)
      .then((loaded) => !controller.signal.aborted && setPoints(loaded))
      .catch(() => {}); // the map then shows no route, which is true; the plan would not be
    return () => controller.abort();
  }, [id, endedEarly]);

  // The server starts sending before it answers, so a later journey that still
  // says "failed" means the new attempt failed too.
  useEffect(() => {
    if (succeeded && state === "push_failed") {
      setAttempt((count) => count + 1);
    }
  }, [journey]); // only when a newer journey arrives

  const scene = useMemo(() => finishedScene(journey, points), [journey, points]);
  useEffect(() => onScene(scene), [onScene, scene]);

  const title = endedEarly ? "기록을 저장했어요" : `${journey.trip.legs.at(-1)?.end ?? journey.leg.end} 도착`;

  return (
    <section aria-label="여정 마침" className="panel">
      <div className="panel__body">
        {state === "pushing" ? (
          <>
            <p className="panel__line">기록을 보내는 중</p>
            <progress
              aria-label="기록을 보내는 중"
              className="send-progress"
              max={100}
              value={journey.transfer.progress_percent}
            />
          </>
        ) : null}

        {state === "completed" ? (
          <>
            <h1 className="panel__title">{title}</h1>
            {merged ? <p className="panel__note">타임라인에 합쳤어요</p> : null}
            {error ? <p className="panel__error" role="alert">{error}</p> : null}
            <div className="panel__actions">
              {merged ? null : (
                <Button
                  disabled={locked}
                  onClick={() => void run(
                    commitCurrentJourneyTimeline,
                    () => {
                      setMergedId(id);
                      onRefresh();
                    },
                    () => "타임라인에 합치지 못했어요. 잠시 후 다시 시도해 주세요.",
                  )}
                  variant="secondary"
                >
                  타임라인에 합치기
                </Button>
              )}
              <Button disabled={locked} onClick={() => void run(dismissCurrentJourney, onRefresh)}>완료</Button>
            </div>
          </>
        ) : null}

        {journey.state === "push_failed" ? (
          <>
            <h1 className="panel__title panel__title--message">{journey.transfer.message}</h1>
            <p className="panel__note">기록은 그대로 저장되어 있어요.</p>
            {error ? <p className="panel__error" role="alert">{error}</p> : null}
            <div className="panel__actions">
              <Button disabled={locked} onClick={onLater} variant="secondary">나중에</Button>
              <Button
                disabled={locked}
                onClick={() => void run(
                  retryCurrentJourneyPush, onRefresh, () => "다시 보내지 못했어요. 잠시 후 다시 시도해 주세요.",
                )}
              >
                다시 보내기
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
