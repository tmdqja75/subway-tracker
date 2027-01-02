import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MapScene } from "../../lib/map-scene";
import { createMapEngine } from "./engine";

const fake = vi.hoisted(() => {
  type Handler = (event?: unknown) => void;
  const maps: FakeMap[] = [];
  const renderers: Array<{ dispose: ReturnType<typeof import("vitest").vi.fn> }> = [];
  const state = { failConstructor: false };
  class FakeMap {
    handlers: Record<string, Handler[]> = {};
    sources: Record<string, { setData: ReturnType<typeof vi.fn> }> = {};
    layers: Array<Record<string, any>> = [
      { id: "background", type: "background" },
      { id: "building-3d", type: "fill-extrusion" },
      { id: "poi_r1", type: "symbol" },
      { id: "road_major", type: "line" },
      { id: "water", type: "fill" },
    ];
    canvasContainer = document.createElement("div");
    easeTo = vi.fn();
    jumpTo = vi.fn();
    remove = vi.fn();
    triggerRepaint = vi.fn();
    setPaintProperty = vi.fn();
    setLayoutProperty = vi.fn();
    addControl = vi.fn();
    constructor(public options: Record<string, unknown>) {
      if (state.failConstructor) throw new Error("no WebGL");
      maps.push(this);
    }
    on(type: string, handler: Handler) {
      (this.handlers[type] ??= []).push(handler);
      return this;
    }
    fire(type: string, event?: unknown) {
      this.handlers[type]?.forEach((handler) => handler(event));
    }
    getStyle() { return { layers: this.layers }; }
    getLayer(id: string) { return this.layers.find((layer) => layer.id === id); }
    addLayer(layer: Record<string, any>) {
      this.layers.push(layer);
      layer.onAdd?.(this, {});
    }
    addSource(id: string) { this.sources[id] = { setData: vi.fn() }; }
    getSource(id: string) { return this.sources[id]; }
    getCanvas() { return document.createElement("canvas"); }
    getCanvasContainer() { return this.canvasContainer; }
    getContainer() { return { clientWidth: 390, clientHeight: 844 }; }
    getZoom() { return 12; }
    getCenter() { return { lng: 127, lat: 37.5 }; }
    project([lng, lat]: [number, number]) { return { x: (lng - 127) * 10_000 + 200, y: (37.5 - lat) * 10_000 + 200 }; }
    unproject({ x, y }: { x: number; y: number }) { return { lng: (x - 200) / 10_000 + 127, lat: 37.5 - (y - 200) / 10_000 }; }
    render() { this.getLayer("trains")?.render({}, { defaultProjectionData: { mainMatrix: Array(16).fill(1) } }); this.fire("render"); }
  }
  return { FakeMap, maps, renderers, state };
});

vi.mock("maplibre-gl", () => {
  class MercatorCoordinate {
    constructor(public x: number, public y: number, public z = 0) {}
    static fromLngLat({ lng, lat }: { lng: number; lat: number }) { return new MercatorCoordinate(lng / 360, -lat / 360); }
    meterInMercatorCoordinateUnits() { return 1 / 40_000_000; }
    toLngLat() { return { lng: this.x * 360, lat: -this.y * 360 }; }
  }
  return { default: { Map: fake.FakeMap, AttributionControl: class {}, MercatorCoordinate } };
});
vi.mock("three", async (original) => ({
  ...await original<typeof import("three")>(),
  WebGLRenderer: class {
    dispose = vi.fn();
    resetState = vi.fn();
    clearDepth = vi.fn();
    render = vi.fn();
    constructor() { fake.renderers.push(this); }
  },
}));

const LINE = "#00A4E3";
function followScene(lon: number, key = "ride"): MapScene {
  return {
    key,
    lines: [{ id: "route", path: [[37.5, 127], [37.5, 127.1]], color: LINE }],
    stops: [{ id: "a", name: "상계", position: [37.5, 127], color: LINE, size: "large", label: true }],
    trains: [{ id: "1", position: [37.5, lon], heading: 90, color: LINE, label: null, selected: true, quiet: false }],
    camera: { mode: "follow", trainId: "1" },
  };
}
function fitScene(key = "pick"): MapScene {
  return {
    ...followScene(127, key),
    trains: ["1", "2"].map((id, i) => ({
      id, position: [37.5, 127 + i / 100] as [number, number], heading: 90, color: LINE,
      label: `${id}행`, selected: i === 0, quiet: i > 0,
    })),
    camera: { mode: "fit", points: [[37.5, 127], [37.6, 127.05]] },
  };
}

const handlers = { onTrainTap: vi.fn(), onFollowChange: vi.fn(), onFail: vi.fn() };
function start(more: Partial<Parameters<typeof createMapEngine>[1]> = {}) {
  const engine = createMapEngine(document.createElement("div"), {
    theme: "light", mapView: "tilted", reducedMotion: false, ...handlers, ...more,
  });
  const map = fake.maps.at(-1)!;
  return { engine, map };
}
const moves = (map: InstanceType<typeof fake.FakeMap>) => map.easeTo.mock.calls.length + map.jumpTo.mock.calls.length;
const drag = (map: InstanceType<typeof fake.FakeMap>) => map.fire("movestart", { originalEvent: {} });

beforeEach(() => {
  vi.clearAllMocks();
  fake.maps.length = 0;
  fake.renderers.length = 0;
  fake.state.failConstructor = false;
});

describe("createMapEngine", () => {
  it("draws every scene on one map", () => {
    const { engine, map } = start();
    engine.setScene(followScene(127.01));
    map.fire("style.load");
    engine.setScene(followScene(127.02));
    engine.setScene(fitScene());
    engine.setTheme("dark");
    engine.setMapView("flat");
    expect(fake.maps).toHaveLength(1);
    expect(fake.renderers).toHaveLength(1);
  });

  it("recolors covered track and plain stops with the theme", () => {
    const { engine, map } = start();
    map.fire("style.load");
    const scene = followScene(127.01);
    engine.setScene({
      ...scene,
      lines: [{ ...scene.lines[0], color: "passed" }],
      stops: [{ ...scene.stops[0], color: "ink" }],
    });
    const colors = () => ["track", "stops"].map((id) => map.sources[id].setData.mock.lastCall![0].features[0].properties.color);
    expect(colors()).toEqual(["#9DB0BF", "#14263B"]);
    engine.setTheme("dark");
    map.fire("style.load");
    expect(colors()).toEqual(["#56687A", "#F1F5F8"]);
  });

  it("does nothing when the scene is the same", () => {
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(followScene(127.01));
    map.triggerRepaint.mockClear();
    const updates = () => Object.values(map.sources).reduce((n, source) => n + source.setData.mock.calls.length, 0);
    const [before, moved] = [updates(), moves(map)];

    engine.setScene(followScene(127.01));

    expect(updates()).toBe(before);
    expect(moves(map)).toBe(moved);
    expect(map.triggerRepaint).not.toHaveBeenCalled();
  });

  it("repaints only while a train is moving", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(followScene(127.01));
    map.render();
    map.triggerRepaint.mockClear();
    map.render();
    expect(map.triggerRepaint).not.toHaveBeenCalled();

    engine.setScene(followScene(127.02));
    map.triggerRepaint.mockClear();
    vi.advanceTimersByTime(2_000);
    map.render();
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_000);
    map.render();
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("jumps to where the train is now after a long pause", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(followScene(127.01));
    vi.advanceTimersByTime(10_000);
    engine.setScene(followScene(127.02));
    expect(map.easeTo).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(600_000); // phone locked
    engine.setScene(followScene(127.2));
    expect(map.easeTo).toHaveBeenCalledTimes(1);
    expect(map.jumpTo).toHaveBeenLastCalledWith(expect.objectContaining({ center: [127.2, 37.5] }));
    map.triggerRepaint.mockClear();
    map.render();
    expect(map.triggerRepaint).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("moves a fitted camera only for a new key", () => {
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(fitScene());
    const moved = moves(map);
    engine.setScene({ ...fitScene(), trains: [] });
    expect(moves(map)).toBe(moved);
    engine.setScene(fitScene("next"));
    expect(moves(map)).toBe(moved + 1);
  });

  it("frames the points again at each step, until the rider moves the map", () => {
    const { engine, map } = start();
    map.fire("style.load");
    const at = (step: number): MapScene => ({
      ...fitScene("ride"), camera: { mode: "fit", points: [[37.5, 127], [37.5, 127 + step / 100]], step },
    });
    engine.setScene(at(3));
    const moved = moves(map);
    engine.setScene({ ...at(3), trains: [] });
    expect(moves(map)).toBe(moved);
    engine.setScene(at(2));
    expect(moves(map)).toBe(moved + 1);

    drag(map);
    engine.setScene(at(1));
    engine.setScene(followScene(127.01)); // the train pulls in
    expect(moves(map)).toBe(moved + 1);
    engine.recenter();
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 15.75 }));
  });

  it("moves in on the train when it pulls in", () => {
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(fitScene("ride"));
    engine.setScene(followScene(127.01));
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ zoom: 15.75, duration: 900 }));
  });

  it("pulses at the rider's stop without keeping the map drawing", () => {
    const { engine, map } = start();
    map.fire("style.load");
    const scene = fitScene();
    engine.setScene({ ...scene, stops: [{ ...scene.stops[0], pulse: true }] });
    map.render();
    const ring = () => map.canvasContainer.querySelector<HTMLElement>(".map-pulse");
    expect(ring()!.style.transform).toBe("translate(200px, 200px)");
    map.triggerRepaint.mockClear();
    map.render();
    expect(map.triggerRepaint).not.toHaveBeenCalled();

    engine.setScene(scene);
    expect(ring()).toBeNull();
  });

  it("follows the train until a drag, then waits for recenter", () => {
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(followScene(127.01));
    engine.setScene(followScene(127.02));
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({
      center: [127.02, 37.5], bearing: 66, pitch: 58, zoom: 15.75, duration: 4_500,
    }));

    map.fire("movestart", {}); // the camera's own move
    expect(handlers.onFollowChange).not.toHaveBeenCalled();
    drag(map);
    drag(map);
    expect(handlers.onFollowChange.mock.calls).toEqual([[false]]);
    const moved = moves(map);
    engine.setScene(followScene(127.03));
    engine.setInset({ left: 0, bottom: 300 });
    expect(moves(map)).toBe(moved);

    engine.recenter();
    expect(handlers.onFollowChange).toHaveBeenLastCalledWith(true);
    expect(moves(map)).toBe(moved + 1);
    engine.setScene(followScene(127.04));
    expect(moves(map)).toBe(moved + 2);
  });

  it("looks straight down with north up in the flat view", () => {
    const { engine, map } = start({ mapView: "flat" });
    engine.setScene(followScene(127.01));
    expect(map.jumpTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 0, bearing: 0 }));
    engine.setMapView("tilted");
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ pitch: 58, bearing: 66 }));
  });

  it("jumps instead of gliding with reduced motion", () => {
    const { engine, map } = start({ reducedMotion: true });
    map.fire("style.load");
    engine.setScene(followScene(127.01));
    engine.setScene(followScene(127.02));
    map.triggerRepaint.mockClear();
    map.render();
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(map.triggerRepaint).not.toHaveBeenCalled();
  });

  it("selects a train from its label or from the car", () => {
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(fitScene());
    map.render();
    const buttons = [...map.canvasContainer.querySelectorAll("button")];
    expect(buttons.map((button) => [button.textContent, button.getAttribute("aria-pressed")])).toEqual([
      ["1행", "true"], ["2행", "false"],
    ]);
    buttons[1].click();
    expect(handlers.onTrainTap).toHaveBeenLastCalledWith("2");

    handlers.onTrainTap.mockClear();
    map.fire("click", { point: { x: 215, y: 205 } }); // near train 1 at 200, 200
    expect(handlers.onTrainTap).toHaveBeenCalledWith("1");
    handlers.onTrainTap.mockClear();
    map.fire("click", { point: { x: 200, y: 260 } });
    expect(handlers.onTrainTap).not.toHaveBeenCalled();
  });

  it("moves a stop's name clear of a car standing there", () => {
    const { engine, map } = start({ reducedMotion: true });
    map.fire("style.load");
    const nameAt = (lon: number) => {
      engine.setScene(followScene(lon));
      map.render();
      return parseFloat(map.canvasContainer.querySelector<HTMLElement>(".map-stop")!.style.transform.slice("translate(".length));
    };
    const usual = nameAt(127.02); // 200px from the stop
    expect(usual).toBe(187);
    expect(nameAt(127)).toBeLessThanOrEqual(usual - 15);
  });

  it("hides buildings and shops, and recolors the ground with the theme", () => {
    const { engine, map } = start();
    map.fire("style.load");
    for (const id of ["building-3d", "poi_r1"]) {
      expect(map.setLayoutProperty).toHaveBeenCalledWith(id, "visibility", "none");
    }
    expect(map.setPaintProperty).toHaveBeenCalledWith("background", "background-color", "#E8EDF0");
    engine.setTheme("dark");
    expect(map.setPaintProperty).toHaveBeenCalledWith("background", "background-color", "#16212D");
  });

  it("puts the trains back after the phone drops the graphics context", () => {
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(followScene(127.01));
    map.fire("webglcontextlost");
    expect(fake.renderers[0].dispose).toHaveBeenCalled();
    map.layers = map.layers.filter((layer) => layer.id !== "trains"); // MapLibre drops custom layers
    map.fire("style.load");
    expect(map.getLayer("trains")).toBeDefined();
    expect(fake.renderers).toHaveLength(2);
  });

  it("reports a failure before the style is ready, not a lost tile after", () => {
    const { map } = start();
    map.fire("style.load");
    map.fire("error", { error: new Error("tile") });
    expect(handlers.onFail).not.toHaveBeenCalled();

    start().map.fire("error", { error: new Error("style") });
    expect(handlers.onFail).toHaveBeenCalledTimes(1);

    fake.state.failConstructor = true;
    start();
    expect(handlers.onFail).toHaveBeenCalledTimes(2);
  });

  it("releases everything", () => {
    const { engine, map } = start();
    map.fire("style.load");
    engine.setScene(followScene(127.01));
    engine.destroy();
    expect(map.remove).toHaveBeenCalledTimes(1);
    expect(fake.renderers[0].dispose).toHaveBeenCalledTimes(1);
  });
});
