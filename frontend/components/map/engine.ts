import maplibregl, {
  type CustomLayerInterface,
  type GeoJSONSource,
  type JumpToOptions,
  type MapLibreEvent,
} from "maplibre-gl";
import { Camera, DirectionalLight, type Group, HemisphereLight, Matrix4, Scene, Vector3, WebGLRenderer } from "three";

import type { MapView } from "../../hooks/use-display-settings";
import { placeLabels, type LabelBox } from "../../lib/labels";
import type { MapScene } from "../../lib/map-scene";
import type { Coordinate } from "../../lib/types";
import { applyPalette, type MapTheme, PALETTE } from "./palette";
import { CAR_LENGTH, createTrainCar, disposeTrainCar } from "./train-model";

export interface MapInset {
  left: number;
  bottom: number;
}

export interface MapEngine {
  setScene(scene: MapScene): void;
  setTheme(theme: MapTheme): void;
  setMapView(view: MapView): void;
  /** Pixels covered by panels. */
  setInset(inset: MapInset): void;
  recenter(): void;
  destroy(): void;
}

export interface MapEngineOptions {
  theme: MapTheme;
  mapView: MapView;
  reducedMotion: boolean;
  onTrainTap(id: string): void;
  onFollowChange(following: boolean): void;
  onFail(): void;
}

const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const CITY: Coordinate = [37.5665, 126.978];
const FOLLOW_ZOOM = 15.75;
const MAX_FIT_ZOOM = 14;
const GLIDE_MS = 4_500; // just under one position update
const STALE_MS = 20_000; // two missed updates: the phone was locked or offline
const CAMERA_MS = 900;
const CAR_PIXELS = 38;
const TAP_RADIUS = 24;
const LABEL_GAP = 13;
const TRAIN_LABEL_EXTRA = 9; // a car is wider than a stop dot
const CROWDED_LABEL_EXTRA = 18; // a stop with a car standing on it
const TILE_SIZE = 512;
const EARTH_CIRCUMFERENCE = 40_075_017;

type SceneTrain = MapScene["trains"][number];
interface Pose {
  position: Coordinate;
  heading: number;
}
interface Car {
  color: string;
  model: Group;
  from: Pose;
  to: Pose;
  startedAt: number;
}

const toLngLat = ([lat, lon]: Coordinate): [number, number] => [lon, lat];
const stepOf = ({ camera }: MapScene) => (camera.mode === "fit" ? camera.step : undefined);
const clamp = (value: number) => Math.min(Math.max(value, 0), 1);

function poseAt(car: Car, now: number): Pose {
  const f = clamp((now - car.startedAt) / GLIDE_MS);
  const turn = ((car.to.heading - car.from.heading + 540) % 360) - 180; // the short way round
  return {
    position: [
      car.from.position[0] + (car.to.position[0] - car.from.position[0]) * f,
      car.from.position[1] + (car.to.position[1] - car.from.position[1]) * f,
    ],
    heading: car.from.heading + turn * f,
  };
}

/**
 * The only file that talks to MapLibre and three.js, and the only place that
 * turns our [lat, lon] into their [lon, lat].
 */
export function createMapEngine(container: HTMLElement, options: MapEngineOptions): MapEngine {
  try {
    return buildEngine(container, options);
  } catch {
    options.onFail();
    const nothing = () => {};
    return {
      setScene: nothing, setTheme: nothing, setMapView: nothing, setInset: nothing, recenter: nothing, destroy: nothing,
    };
  }
}

function buildEngine(container: HTMLElement, options: MapEngineOptions): MapEngine {
  let { theme, mapView } = options;
  let scene: MapScene | null = null;
  let inset: MapInset = { left: 0, bottom: 0 };
  let styled = false;
  let following = true; // false once the rider moves the map
  let placed = false; // the first view appears without a flight
  let updatedAt = 0; // wall clock: performance.now() may stand still while a phone sleeps
  let renderer: WebGLRenderer | null = null;

  const map = new maplibregl.Map({
    container,
    style: STYLE_URL,
    center: toLngLat(CITY),
    zoom: 10.5,
    attributionControl: false,
    canvasContextAttributes: { antialias: true },
    localIdeographFontFamily: '"Seoul Namsan", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif',
    locale: { "Map.Title": "지도", "AttributionControl.ToggleAttribution": "지도 출처" },
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "top-left");

  // --- cars ---------------------------------------------------------------

  const cars = new Map<string, Car>();
  const world = new Scene();
  const camera = new Camera();
  const sun = new DirectionalLight("#FFFFFF", 2.4);
  sun.position.set(-200, -150, 400);
  world.add(new HemisphereLight("#FFFFFF", "#9FB0BF", 2.2), sun);

  function syncCars(trains: SceneTrain[], jump: boolean) {
    const now = performance.now();
    for (const [id, car] of cars) {
      const train = trains.find((item) => item.id === id);
      if (!train || train.color !== car.color) {
        world.remove(car.model);
        disposeTrainCar(car.model);
        cars.delete(id);
      }
    }
    for (const { id, color, position, heading } of trains) {
      const to = { position, heading };
      const car = cars.get(id);
      if (!car) {
        const model = createTrainCar(color);
        world.add(model);
        cars.set(id, { color, model, from: to, to, startedAt: now - GLIDE_MS });
      } else if (car.to.heading !== heading || car.to.position.join() !== position.join()) {
        car.from = jump ? to : poseAt(car, now);
        car.to = to;
        car.startedAt = jump ? now - GLIDE_MS : now;
      }
    }
  }

  const trainLayer: CustomLayerInterface = {
    id: "trains",
    type: "custom",
    renderingMode: "3d",
    onAdd(_map, gl) {
      renderer = new WebGLRenderer({ canvas: map.getCanvas(), context: gl as WebGL2RenderingContext, antialias: true });
      renderer.autoClear = false;
    },
    render(_gl, args) {
      if (!renderer || cars.size === 0) {
        return;
      }
      const now = performance.now();
      const center = map.getCenter();
      // Measuring from the middle of the view keeps far-apart cars exact.
      const origin = maplibregl.MercatorCoordinate.fromLngLat(center, 0);
      const unit = origin.meterInMercatorCoordinateUnits();
      const metresPerPixel =
        EARTH_CIRCUMFERENCE * Math.cos(center.lat * Math.PI / 180) / (TILE_SIZE * 2 ** map.getZoom());
      const scale = Math.max(1, metresPerPixel * CAR_PIXELS / CAR_LENGTH);
      let moving = false;
      for (const car of cars.values()) {
        const { position, heading } = poseAt(car, now);
        const at = maplibregl.MercatorCoordinate.fromLngLat({ lng: position[1], lat: position[0] }, 0);
        car.model.position.set((at.x - origin.x) / unit, (origin.y - at.y) / unit, 2);
        car.model.rotation.z = -heading * Math.PI / 180;
        car.model.scale.setScalar(scale);
        moving ||= now - car.startedAt < GLIDE_MS;
      }
      camera.projectionMatrix = new Matrix4()
        .fromArray(args.defaultProjectionData.mainMatrix)
        .multiply(new Matrix4().makeTranslation(origin.x, origin.y, origin.z).scale(new Vector3(unit, -unit, unit)));
      renderer.resetState();
      renderer.clearDepth(); // the train is always drawn above the ground
      renderer.render(world, camera);
      if (moving) {
        map.triggerRepaint();
      }
    },
  };

  // --- track and stops ----------------------------------------------------

  function drawGround() {
    if (!styled || !scene) {
      return;
    }
    const palette = PALETTE[theme];
    const tint = (color: string) => (color === "passed" || color === "ink" ? palette[color] : color);
    map.getSource<GeoJSONSource>("track")?.setData({
      type: "FeatureCollection",
      features: scene.lines.filter((line) => line.path.length >= 2).map((line) => ({
        type: "Feature",
        properties: { color: tint(line.color) },
        geometry: { type: "LineString", coordinates: line.path.map(toLngLat) },
      })),
    });
    map.getSource<GeoJSONSource>("stops")?.setData({
      type: "FeatureCollection",
      features: scene.stops.map((stop) => ({
        type: "Feature",
        properties: { color: tint(stop.color), fill: palette.stop, large: stop.size === "large" },
        geometry: { type: "Point", coordinates: toLngLat(stop.position) },
      })),
    });
  }

  // Runs again when the phone drops and restores the graphics context, which
  // keeps the sources but loses the custom layer.
  function onStyleLoad() {
    applyPalette(map, theme);
    const empty = { type: "geojson" as const, data: { type: "FeatureCollection" as const, features: [] } };
    if (!map.getSource("track")) {
      map.addSource("track", empty);
      map.addSource("stops", empty);
      map.addLayer({
        id: "track", type: "line", source: "track",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 11, 6, 15.75, 9] },
      });
      const large = (yes: number, no: number) => ["case", ["get", "large"], yes, no] as ["case", ["get", string], number, number];
      map.addLayer({
        id: "stops", type: "circle", source: "stops",
        paint: {
          "circle-color": ["get", "fill"],
          "circle-stroke-color": ["get", "color"],
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, large(6, 3.5), 15.75, large(9, 8)],
          "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 11, large(4, 2.5), 15.75, 4],
          "circle-pitch-alignment": "map",
        },
      });
    }
    if (!map.getLayer(trainLayer.id)) {
      map.addLayer(trainLayer);
    }
    styled = true;
    drawGround();
  }

  // --- labels -------------------------------------------------------------

  const labelRoot = document.createElement("div");
  labelRoot.className = "map-labels";
  map.getCanvasContainer().append(labelRoot);
  const pulses = new Map<string, HTMLElement>(); // animated by CSS, so the map itself can rest
  const labels = new Map<string, { element: HTMLElement; box: Omit<LabelBox, "x" | "y">; extra: number; trainId?: string }>();

  function syncLabels({ stops, trains }: MapScene) {
    const wanted = new Map<string, () => void>();
    const label = (id: string, tag: "span" | "button", text: string, className: string, priority: number, trainId?: string) =>
      wanted.set(id, () => {
        let entry = labels.get(id);
        if (!entry) {
          const element = document.createElement(tag);
          if (trainId !== undefined) {
            (element as HTMLButtonElement).type = "button";
            element.addEventListener("click", (event) => {
              event.stopPropagation(); // the map would look for a car under the label
              options.onTrainTap(trainId);
            });
          }
          labelRoot.append(element);
          entry = { element, box: { id, width: 0, height: 0, priority }, extra: trainId === undefined ? 0 : TRAIN_LABEL_EXTRA, trainId };
          labels.set(id, entry);
        }
        if (entry.element.textContent !== text || entry.element.className !== className) {
          entry.element.textContent = text;
          entry.element.className = className;
          entry.box.width = 0; // measured again when drawn
        }
        entry.box.priority = priority;
      });

    stops.filter((stop) => stop.label).forEach((stop, index) => {
      const large = stop.size === "large";
      label(`stop:${stop.id}`, "span", stop.name, `map-stop${large ? " map-stop--large" : ""}`, (large ? 2_000 : 0) - index);
    });
    trains.forEach((train, index) => {
      if (train.label !== null) {
        const look = train.selected ? " map-train--selected" : train.quiet ? " map-train--quiet" : "";
        label(`train:${train.id}`, "button", train.label, `map-train${look}`, train.selected ? 3_000 : 1_000 - index, train.id);
      }
    });

    for (const [id, { element }] of labels) {
      if (!wanted.has(id)) {
        element.remove();
        labels.delete(id);
      }
    }
    wanted.forEach((apply) => apply());
    for (const train of trains) {
      labels.get(`train:${train.id}`)?.element.setAttribute("aria-pressed", String(train.selected));
    }
  }

  function syncPulses({ stops }: MapScene) {
    const wanted = stops.filter((stop) => stop.pulse);
    for (const [id, element] of pulses) {
      if (!wanted.some((stop) => stop.id === id)) {
        element.remove();
        pulses.delete(id);
      }
    }
    for (const { id, color } of wanted) {
      let element = pulses.get(id);
      if (!element) {
        element = document.createElement("span");
        element.className = "map-pulse";
        labelRoot.prepend(element); // under the names
        pulses.set(id, element);
      }
      element.style.setProperty("--line", color);
    }
  }

  /** Where a coordinate is on screen, or null when it is behind the tilted camera. */
  function toScreen(position: Coordinate): { x: number; y: number } | null {
    const point = map.project(toLngLat(position));
    const back = map.unproject(point);
    return Math.abs(back.lat - position[0]) + Math.abs(back.lng - position[1]) < 0.01 ? point : null;
  }

  function drawLabels() {
    if (!scene) {
      return;
    }
    const now = performance.now();
    const boxes: LabelBox[] = [];
    const extras = new Map<string, number>();
    const parked = [...cars.values()].flatMap((car) => toScreen(poseAt(car, now).position) ?? []);
    for (const { element, box, extra, trainId } of labels.values()) {
      const car = trainId === undefined ? undefined : cars.get(trainId);
      const position = car ? poseAt(car, now).position : scene.stops.find((stop) => `stop:${stop.id}` === box.id)?.position;
      const point = position && toScreen(position);
      if (!point) {
        element.style.visibility = "hidden";
        continue;
      }
      if (box.width === 0) {
        box.width = element.offsetWidth;
        box.height = element.offsetHeight;
      }
      const crowded = !car && parked.some((at) => Math.hypot(at.x - point.x, at.y - point.y) < CAR_PIXELS);
      extras.set(box.id, crowded ? CROWDED_LABEL_EXTRA : extra);
      boxes.push({ ...box, width: box.width + extras.get(box.id)!, x: point.x, y: point.y });
    }
    for (const [id, element] of pulses) {
      const stop = scene.stops.find((item) => item.id === id);
      const point = stop && toScreen(stop.position);
      element.style.visibility = point ? "visible" : "hidden";
      if (point) {
        element.style.transform = `translate(${Math.round(point.x)}px, ${Math.round(point.y)}px)`;
      }
    }
    const sides = placeLabels(boxes, LABEL_GAP, map.getContainer().clientWidth);
    for (const { id, x, y, width, height } of boxes) {
      const { element } = labels.get(id)!;
      const left = sides[id] === "right" ? x + LABEL_GAP + extras.get(id)! : x - LABEL_GAP - width;
      element.style.visibility = sides[id] === "hidden" ? "hidden" : "visible";
      element.style.transform = `translate(${Math.round(left)}px, ${Math.round(y - height / 2)}px)`;
    }
  }

  // --- camera -------------------------------------------------------------

  function viewFor({ camera: wanted, trains }: MapScene): JumpToOptions | null {
    const tilted = mapView === "tilted";
    const padding = { top: 100, right: 0, bottom: inset.bottom, left: inset.left };
    if (wanted.mode === "city") {
      return { center: toLngLat(CITY), zoom: 10.5, bearing: 0, pitch: tilted ? 35 : 0, padding };
    }
    if (wanted.mode === "follow") {
      const train = trains.find((item) => item.id === wanted.trainId);
      return train
        ? {
            center: toLngLat(train.position),
            zoom: FOLLOW_ZOOM,
            bearing: tilted ? train.heading - 24 : 0,
            pitch: tilted ? 58 : 0,
            padding,
          }
        : null;
    }
    if (wanted.points.length === 0) {
      return null;
    }
    // Room for labels beside the outermost points.
    const side = trains.length > 0 ? 84 : 64;
    const room = { top: 96, right: side, bottom: inset.bottom + 40, left: inset.left + side };
    const { clientWidth, clientHeight } = map.getContainer();
    const points = wanted.points.map(([lat, lng]) => maplibregl.MercatorCoordinate.fromLngLat({ lat, lng }));
    const span = (values: number[]) => [Math.min(...values), Math.max(...values)];
    const [west, east] = span(points.map((point) => point.x));
    const [north, south] = span(points.map((point) => point.y));
    const fits = Math.min(
      Math.max(clientWidth - room.left - room.right, 80) / (east - west),
      Math.max(clientHeight - room.top - room.bottom, 80) / (south - north),
    );
    const middle = new maplibregl.MercatorCoordinate((west + east) / 2, (north + south) / 2).toLngLat();
    return {
      center: [middle.lng, middle.lat],
      zoom: Math.min(Math.log2(fits / TILE_SIZE), MAX_FIT_ZOOM),
      bearing: 0,
      pitch: tilted ? (trains.length > 0 ? 22 : 35) : 0,
      padding: room,
    };
  }

  function moveCamera(duration: number, easing?: (t: number) => number) {
    const view = scene && viewFor(scene);
    if (!view) {
      return;
    }
    if (options.reducedMotion || !placed) {
      map.jumpTo(view);
    } else {
      map.easeTo({ ...view, duration, ...(easing ? { easing } : {}) });
    }
    placed = true;
  }

  function setFollowing(next: boolean) {
    if (following !== next) {
      following = next;
      options.onFollowChange(next);
    }
  }

  // --- events -------------------------------------------------------------

  map.on("style.load", () => {
    try {
      onStyleLoad();
    } catch {
      options.onFail();
    }
  });
  map.on("error", () => {
    if (!styled) {
      options.onFail(); // later errors are single tiles; the rest of the map still works
    }
  });
  map.on("webglcontextlost", () => {
    renderer?.dispose();
    renderer = null;
  });
  map.on("movestart", (event: MapLibreEvent) => {
    if (event.originalEvent) {
      setFollowing(false);
    }
  });
  map.on("click", ({ point }) => {
    const now = performance.now();
    let nearest: { id: string; distance: number } | null = null;
    for (const [id, car] of cars) {
      const at = toScreen(poseAt(car, now).position);
      const distance = at ? Math.hypot(at.x - point.x, at.y - point.y) : Infinity;
      if (distance <= TAP_RADIUS && distance < (nearest?.distance ?? Infinity)) {
        nearest = { id, distance };
      }
    }
    if (nearest) {
      options.onTrainTap(nearest.id);
    }
  });
  map.on("render", drawLabels);
  let destroyed = false;
  void document.fonts?.ready.then(() => {
    if (!destroyed) {
      labels.forEach(({ box }) => (box.width = 0));
      map.triggerRepaint();
    }
  });

  return {
    setScene(next) {
      const previous = scene;
      const stale = Date.now() - updatedAt > STALE_MS;
      updatedAt = Date.now();
      if (JSON.stringify(previous) === JSON.stringify(next)) {
        return;
      }
      scene = next;
      if (stale) {
        placed = false;
      }
      syncCars(next.trains, stale || options.reducedMotion);
      syncLabels(next);
      syncPulses(next);
      if (JSON.stringify([previous?.lines, previous?.stops]) !== JSON.stringify([next.lines, next.stops])) {
        drawGround();
      }
      if (previous?.key !== next.key) {
        setFollowing(true);
        moveCamera(CAMERA_MS);
      } else if (following && previous.camera.mode !== next.camera.mode) {
        moveCamera(CAMERA_MS);
      } else if (following && (next.camera.mode === "follow"
        ? JSON.stringify(previous.trains) !== JSON.stringify(next.trains)
        : stepOf(previous) !== stepOf(next))) {
        moveCamera(GLIDE_MS, (t) => t); // in step with the car
      }
      map.triggerRepaint();
    },
    setTheme(next) {
      if (next !== theme) {
        theme = next;
        if (styled) {
          applyPalette(map, theme);
          drawGround();
        }
      }
    },
    setMapView(next) {
      if (next !== mapView) {
        mapView = next;
        setFollowing(true);
        moveCamera(CAMERA_MS);
      }
    },
    setInset(next) {
      if (next.left !== inset.left || next.bottom !== inset.bottom) {
        inset = next;
        if (following) {
          moveCamera(400);
        }
      }
    },
    recenter() {
      setFollowing(true);
      moveCamera(CAMERA_MS);
    },
    destroy() {
      destroyed = true;
      cars.forEach(({ model }) => disposeTrainCar(model));
      cars.clear();
      renderer?.dispose();
      renderer = null;
      map.remove();
    },
  };
}
