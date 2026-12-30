"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";

export type Theme = "auto" | "light" | "dark";
export type MapView = "tilted" | "flat";

export interface DisplaySettings {
  theme: Theme;
  mapView: MapView;
}

const KEY = "display"; // app/layout.tsx reads the same key before the first paint
const DARK_QUERY = "(prefers-color-scheme: dark)";
const listeners = new Set<() => void>();

function readStored(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // storage blocked: use the defaults
  }
}

function parse(stored: string | null): DisplaySettings {
  let value: Partial<Record<keyof DisplaySettings, unknown>> | null = null;
  try {
    value = JSON.parse(stored ?? "{}");
  } catch {
    // broken text: use the defaults
  }
  return {
    theme: value?.theme === "light" || value?.theme === "dark" ? value.theme : "auto",
    mapView: value?.mapView === "flat" ? "flat" : "tilted",
  };
}

function save(change: Partial<DisplaySettings>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...parse(readStored()), ...change }));
  } catch {
    return;
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function subscribeSystem(listener: () => void) {
  const query = matchMedia(DARK_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

const systemIsDark = () => matchMedia(DARK_QUERY).matches;

function resolve(theme: Theme, systemDark: boolean): "light" | "dark" {
  return theme === "auto" ? (systemDark ? "dark" : "light") : theme;
}

export function useDisplaySettings() {
  const stored = useSyncExternalStore(subscribe, readStored, () => null);
  const systemDark = useSyncExternalStore(subscribeSystem, systemIsDark, () => false);
  const settings = useMemo(() => parse(stored), [stored]);
  const resolvedTheme = resolve(settings.theme, systemDark);

  useEffect(() => {
    // Read the live values: the first render after loading still holds the server's.
    document.documentElement.dataset.theme = resolve(parse(readStored()).theme, systemIsDark());
  }, [resolvedTheme]);

  return {
    ...settings,
    resolvedTheme,
    setTheme: (theme: Theme) => save({ theme }),
    setMapView: (mapView: MapView) => save({ mapView }),
  };
}
