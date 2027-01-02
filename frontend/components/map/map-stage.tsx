"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import "./map.css";

import { useEffect, useRef, useState } from "react";

import type { MapView } from "../../hooks/use-display-settings";
import type { MapScene } from "../../lib/map-scene";
import type { MapEngine, MapInset } from "./engine";

export interface MapStageProps {
  scene: MapScene;
  inset: MapInset;
  theme: "light" | "dark";
  mapView: MapView;
  onTrainTap(id: string): void;
}

/** Mounted once for the life of the page. When the map can't run, the panels stand on a plain background. */
export function MapStage(props: MapStageProps) {
  const { scene, inset, theme, mapView } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [following, setFollowing] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const fail = () => {
      if (active) {
        setFailed(true);
      }
    };
    // Loaded in the browser only: the static export has no window to draw in.
    import("./engine")
      .then(({ createMapEngine }) => {
        if (!active || !containerRef.current) {
          return;
        }
        const now = latest.current;
        const engine = createMapEngine(containerRef.current, {
          theme: now.theme,
          mapView: now.mapView,
          reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
          onTrainTap: (id) => latest.current.onTrainTap(id),
          onFollowChange: setFollowing,
          onFail: fail,
        });
        engineRef.current = engine;
        engine.setInset(now.inset);
        engine.setScene(now.scene);
      })
      .catch(fail);
    return () => {
      active = false;
      engineRef.current?.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (failed) {
      engineRef.current?.destroy();
      engineRef.current = null;
    }
  }, [failed]);

  useEffect(() => engineRef.current?.setTheme(theme), [theme]);
  useEffect(() => engineRef.current?.setMapView(mapView), [mapView]);
  useEffect(() => engineRef.current?.setInset(inset), [inset.left, inset.bottom]);
  useEffect(() => engineRef.current?.setScene(scene), [scene]);

  const tracking = scene.camera.mode === "follow" || (scene.camera.mode === "fit" && scene.camera.step !== undefined);

  return (
    <div className="map-stage" data-failed={failed || undefined}>
      <div className="map-stage__canvas" ref={containerRef} />
      {!failed && !following && tracking ? (
        <button
          aria-label="내 열차로 돌아가기"
          className="round-button map-stage__locate"
          onClick={() => engineRef.current?.recenter()}
          type="button"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 3l7 17-7-4-7 4z" /></svg>
        </button>
      ) : null}
    </div>
  );
}
