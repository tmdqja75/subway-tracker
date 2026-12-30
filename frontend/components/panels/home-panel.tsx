"use client";

import { useLockedAction } from "../../hooks/use-locked-action";
import { startJourney } from "../../lib/api";
import { geometryForLiveLeg } from "../../lib/geometry";
import { getLineColor } from "../../lib/line-colors";
import type { MapScene } from "../../lib/map-scene";
import type { Coordinate, LegStation, SavedRoute } from "../../lib/types";
import { Button } from "../ui/button";
import { LineBar } from "../ui/line-bar";

export const START_ERROR = "여정을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.";

/** The first saved route, or central Seoul. */
export function homeScene(routes: SavedRoute[]): MapScene {
  const legs = routes[0]?.itinerary.legs ?? [];
  const lines = legs.map((leg, index) => ({
    id: String(index), path: geometryForLiveLeg(leg), color: getLineColor(leg.line_key),
  }));
  const stop = (id: string, at: LegStation | undefined, end: boolean) => at ? [{
    id,
    name: at.name,
    position: [at.lat, at.lon] as Coordinate,
    color: "ink",
    size: end ? "large" as const : "small" as const,
    label: end,
  }] : [];
  return {
    key: `home:${routes[0]?.id ?? "city"}`,
    lines,
    stops: [
      ...legs.flatMap((leg, index) => stop(String(index), leg.stations[0], index === 0)),
      ...stop("end", legs.at(-1)?.stations.at(-1), true),
    ],
    trains: [],
    camera: legs.length ? { mode: "fit", points: lines.flatMap((line) => line.path) } : { mode: "city" },
  };
}

interface HomePanelProps {
  /** `null` until they load. */
  routes: SavedRoute[] | null;
  failed: boolean;
  onRetry: () => void;
  onStarted: () => void;
  onSearch: () => void;
}

export function HomePanel({ routes, failed, onRetry, onStarted, onSearch }: HomePanelProps) {
  const { run, locked, error } = useLockedAction("");

  return (
    <section aria-label="저장한 경로" className="panel home-panel">
      {error ? <p className="panel__error" role="alert">{error}</p> : null}
      {routes?.length ? (
        <ul className="route-rows">
          {routes.map(({ id, name, itinerary }) => (
            <li key={id}>
              <button
                className="route-row"
                disabled={locked}
                onClick={() => void run((signal) => startJourney({ itinerary }, signal), onStarted, () => START_ERROR)}
                type="button"
              >
                <span className="route-row__text">
                  <b>{name}</b>
                  <span>{itinerary.legs[0]?.start_name}에서 {itinerary.legs.at(-1)?.end_name}</span>
                </span>
                <LineBar legs={itinerary.legs} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {routes?.length === 0 ? (
        <p className="panel__line">자주 타는 경로를 저장해 두면 한 번에 시작할 수 있어요.</p>
      ) : null}
      {!routes && failed ? (
        <div className="home-panel__failed">
          <p>저장한 경로를 불러오지 못했어요.</p>
          <Button onClick={onRetry} variant="ghost">다시 시도</Button>
        </div>
      ) : null}
      <Button className="home-panel__search" disabled={locked} onClick={onSearch} variant="secondary">
        다른 역으로 가기
      </Button>
    </section>
  );
}
