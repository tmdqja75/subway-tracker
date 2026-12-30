import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDisplaySettings } from "./use-display-settings";

let systemDark = false;
let listeners: Array<() => void> = [];

function setSystemDark(dark: boolean) {
  systemDark = dark;
  listeners.forEach((listener) => listener());
}

beforeEach(() => {
  systemDark = false;
  listeners = [];
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return systemDark;
    },
    addEventListener: (_: string, listener: () => void) => listeners.push(listener),
    removeEventListener: (_: string, listener: () => void) => {
      listeners = listeners.filter((item) => item !== listener);
    },
  }));
});

afterEach(() => vi.unstubAllGlobals());

describe("useDisplaySettings", () => {
  it("starts with the phone's theme and a tilted map", () => {
    const { result } = renderHook(() => useDisplaySettings());
    expect(result.current).toMatchObject({ theme: "auto", mapView: "tilted", resolvedTheme: "light" });
  });

  it("keeps choices after leaving and coming back", () => {
    const first = renderHook(() => useDisplaySettings());
    act(() => first.result.current.setTheme("dark"));
    act(() => first.result.current.setMapView("flat"));
    first.unmount();

    const second = renderHook(() => useDisplaySettings());
    expect(second.result.current).toMatchObject({ theme: "dark", mapView: "flat", resolvedTheme: "dark" });
  });

  it.each(["{", "null", '"dark"', '{"theme":"neon","mapView":3}'])("ignores broken stored text %s", (stored) => {
    localStorage.setItem("display", stored);
    const { result } = renderHook(() => useDisplaySettings());
    expect(result.current).toMatchObject({ theme: "auto", mapView: "tilted" });
  });

  it("follows the phone when it switches to dark, unless a theme is chosen", () => {
    const { result } = renderHook(() => useDisplaySettings());
    act(() => setSystemDark(true));
    expect(result.current.resolvedTheme).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    act(() => result.current.setTheme("light"));
    expect(result.current.resolvedTheme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("shares one choice between every user of the hook", () => {
    const settings = renderHook(() => useDisplaySettings());
    const map = renderHook(() => useDisplaySettings());
    act(() => settings.result.current.setMapView("flat"));
    expect(map.result.current.mapView).toBe("flat");
  });
});
