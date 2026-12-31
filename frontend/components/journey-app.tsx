"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useCurrentJourney } from "../hooks/use-current-journey";
import { useDisplaySettings } from "../hooks/use-display-settings";
import { useHashView } from "../hooks/use-hash-view";
import { getSavedRoutes } from "../lib/api";
import type { MapScene } from "../lib/map-scene";
import type { SavedRoute } from "../lib/types";
import type { MapInset } from "./map/engine";
import { MapStage } from "./map/map-stage";
import { FinishedPanel } from "./panels/finished-panel";
import { HomePanel, homeScene } from "./panels/home-panel";
import { PickTrainPanel } from "./panels/pick-train-panel";
import { RidePanel } from "./panels/ride-panel";
import { SearchPanel } from "./panels/search-panel";
import { SettingsPanel } from "./panels/settings-panel";
import { Button } from "./ui/button";

const CITY = homeScene([]);

function useSavedRoutes() {
  const [routes, setRoutes] = useState<SavedRoute[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    getSavedRoutes().then(setRoutes, () => setFailed(true));
  }, []);
  useEffect(load, [load]);
  return { routes, failed, load, setRoutes };
}

/** How much of the map the panel covers: its height on a phone, its width on a wide screen. */
function useInset(diagramOpen: boolean) {
  const dockRef = useRef<HTMLDivElement>(null);
  const [inset, setInset] = useState<MapInset>({ left: 0, bottom: 0 });
  useLayoutEffect(() => {
    const dock = dockRef.current!;
    const measure = () => {
      const box = dock.getBoundingClientRect();
      const stops = dock.querySelector(".ride-stops")?.getBoundingClientRect();
      setInset(box.width < window.innerWidth
        ? { left: box.right, bottom: 0 }
        : { left: stops?.right ?? 0, bottom: box.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [diagramOpen]);
  return { dockRef, inset };
}

export function JourneyApp() {
  const { snapshot, error, retrying, refresh } = useCurrentJourney();
  const saved = useSavedRoutes();
  const display = useDisplaySettings();
  const { view, open, close } = useHashView();
  const [panelScene, setPanelScene] = useState<MapScene | null>(null);
  const [tappedTrain, setTappedTrain] = useState<{ id: string; at: number } | null>(null);
  const [diagramOpen, setDiagramOpen] = useState(false);
  const [laterId, setLaterId] = useState<number | null>(null);
  const { dockRef, inset } = useInset(diagramOpen);

  const isLater = snapshot?.state === "push_failed" && snapshot.journey_id === laterId;
  const isHome = snapshot?.state === "idle" || isLater;
  const ride = snapshot && snapshot.state !== "idle" ? `${snapshot.journey_id}:${snapshot.leg_idx}` : "";
  const screen = `${snapshot?.state}:${ride}`;

  useEffect(() => {
    setDiagramOpen(false);
    setTappedTrain(null);
  }, [screen]);
  useEffect(() => {
    if (snapshot && !isLater) {
      setLaterId(null);
    }
  }, [snapshot, isLater]);
  useEffect(() => {
    if (isHome) {
      setPanelScene(null);
    }
  }, [isHome]);

  const home = useMemo(() => homeScene(saved.routes ?? []), [saved.routes]);
  const scene = isHome ? home : panelScene ?? CITY;

  const toggleDiagram = () => setDiagramOpen((shown) => !shown);
  const onStarted = () => {
    close();
    refresh();
  };
  const onSaved = (route: SavedRoute) => {
    if (saved.routes) {
      saved.setRoutes([...saved.routes, route]);
    } else {
      saved.load();
    }
    close();
  };

  return (
    <main aria-label="지하철 여정">
      <div inert={view !== null}>
        {/* The map is a big download. On a slow connection it would hold up the first answer. */}
        {snapshot ? (
          <MapStage
            inset={inset}
            mapView={display.mapView}
            onTrainTap={(id) => setTappedTrain({ id, at: Date.now() })}
            scene={scene}
            theme={display.resolvedTheme}
          />
        ) : null}
        <button aria-label="설정" className="round-button settings-button" onClick={() => open("settings")} type="button">
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M4 8h9M19 8h1M4 16h1M11 16h9" /><circle cx="16" cy="8" r="2.5" /><circle cx="8" cy="16" r="2.5" />
          </svg>
        </button>
        <div className="dock" ref={dockRef}>
          {error ? (
            <div className={snapshot ? "panel load-error load-error--over" : "panel load-error"} role="alert">
              <p>{error}</p>
              <Button disabled={retrying} onClick={refresh} variant="ghost">
                {retrying ? "다시 시도 중…" : "다시 시도"}
              </Button>
            </div>
          ) : null}
          {isHome ? (
            <HomePanel
              failed={saved.failed}
              onRetry={saved.load}
              onSearch={() => open("search")}
              onStarted={refresh}
              routes={saved.routes}
            />
          ) : !snapshot ? null : snapshot.state === "awaiting_board" ? (
            <PickTrainPanel
              diagramOpen={diagramOpen}
              journey={snapshot}
              key={ride}
              onDiagramToggle={toggleDiagram}
              onRefresh={refresh}
              onScene={setPanelScene}
              tappedTrain={tappedTrain}
            />
          ) : snapshot.state === "on_train" ? (
            <RidePanel
              diagramOpen={diagramOpen}
              journey={snapshot}
              key={ride}
              onDiagramToggle={toggleDiagram}
              onRefresh={refresh}
              onScene={setPanelScene}
            />
          ) : (
            <FinishedPanel
              journey={snapshot}
              key={ride}
              onLater={() => setLaterId(snapshot.journey_id)}
              onRefresh={refresh}
              onScene={setPanelScene}
            />
          )}
        </div>
      </div>

      {view === "settings" ? (
        <SettingsPanel
          display={display}
          onAddRoute={() => open("add-route")}
          onClose={close}
          onRoutesChange={saved.setRoutes}
          routes={saved.routes}
        />
      ) : view ? (
        <SearchPanel
          key={view}
          mode={view === "search" ? "start" : "save"}
          onClose={close}
          onSaved={onSaved}
          onStarted={onStarted}
        />
      ) : null}
    </main>
  );
}
