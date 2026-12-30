"use client";

import { useEffect, useRef, useState } from "react";

import {
  geometryForLiveLeg,
  hasTrainPosition,
  headingForLiveTrain,
  positionForLiveTrain,
  traveledPathForLiveTrain,
} from "../../lib/geometry";
import { getLineColor } from "../../lib/line-colors";
import { TRAIN_ICON_SVG } from "../../lib/train-icon";
import type { Coordinate, JourneyLegSnapshot, TrainStatus } from "../../lib/types";

type LiveJourneyMapProps = {
  leg: JourneyLegSnapshot;
  train: TrainStatus | null;
  journeyLegKey?: string;
};

type TrainMarker = {
  addTo: (map: any) => unknown;
  remove: () => void;
  setLatLng: (latLng: Coordinate) => unknown;
  setIcon: (icon: LeafletIcon) => unknown;
};

type LeafletIcon = import("leaflet").DivIcon;
type LeafletMarkerOptions = import("leaflet").MarkerOptions;

type LeafletLayer = {
  addTo: (map: any) => unknown;
  remove: () => void;
};

type LeafletPolyline = LeafletLayer & { setLatLngs: (path: Coordinate[]) => unknown };

/** Untraveled part of the route; the traveled part is drawn over it in the line color. */
const UNTRAVELED_ROUTE_COLOR = "#C9CED4";

type LeafletResource = {
  leaflet: {
    divIcon: (options: {
      className: string;
      html: string;
      iconAnchor: [number, number];
      iconSize: [number, number];
    }) => LeafletIcon;
    marker: (position: Coordinate, options: LeafletMarkerOptions) => TrainMarker;
  };
  map: { remove: () => void };
  routeLayer: LeafletLayer | null;
  tileLayer: LeafletLayer | null;
  traveledLayer: LeafletPolyline | null;
  trainMarker: TrainMarker | null;
};

function syncTrainMarker(
  resource: LeafletResource,
  leg: Pick<JourneyLegSnapshot, "shape" | "stations">,
  train: TrainStatus | null,
) {
  resource.traveledLayer?.setLatLngs(traveledPathForLiveTrain(leg, train));

  if (!hasTrainPosition(train)) {
    resource.trainMarker?.remove();
    resource.trainMarker = null;
    return;
  }

  const position = positionForLiveTrain(leg, train);
  const heading = headingForLiveTrain(leg, train);
  const icon = resource.leaflet.divIcon({
    className: "live-journey-map__train-icon",
    html: `<span aria-hidden="true" style="display:block;width:100%;height:100%;transform:rotate(${heading ?? 0}deg)">${TRAIN_ICON_SVG}</span>`,
    iconAnchor: [20, 20],
    iconSize: [40, 40],
  });

  if (resource.trainMarker) {
    resource.trainMarker.setLatLng(position);
    resource.trainMarker.setIcon(icon);
    return;
  }

  resource.trainMarker = resource.leaflet.marker(position, {
    alt: `${train.train_no} 열차 위치`,
    icon,
    title: `${train.train_no} 열차`,
  });
  resource.trainMarker.addTo(resource.map);
}

function cleanupResource(resource: LeafletResource) {
  try {
    resource.trainMarker?.remove();
  } catch {
    // Finish releasing the rest of the map resources even when a Leaflet cleanup fails.
  }
  resource.trainMarker = null;

  try {
    resource.routeLayer?.remove();
  } catch {
    // Finish releasing the rest of the map resources even when a Leaflet cleanup fails.
  }
  resource.routeLayer = null;

  try {
    resource.traveledLayer?.remove();
  } catch {
    // Finish releasing the rest of the map resources even when a Leaflet cleanup fails.
  }
  resource.traveledLayer = null;

  try {
    resource.tileLayer?.remove();
  } catch {
    // Finish releasing the rest of the map resources even when a Leaflet cleanup fails.
  }
  resource.tileLayer = null;

  try {
    resource.map.remove();
  } catch {
    // There is nothing else to release after the map instance.
  }
}

/**
 * A client/effect-only Leaflet boundary. Static generation only receives this
 * inert container; Leaflet itself is loaded after the browser has mounted it.
 */
export function LiveJourneyMap({ leg, train, journeyLegKey = "" }: LiveJourneyMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const resourceRef = useRef<LeafletResource | null>(null);
  const trainRef = useRef(train);
  const [mapError, setMapError] = useState(false);
  const geometry = geometryForLiveLeg(leg);
  const legKey = `${leg.route}:${leg.start}:${leg.end}:${geometry.map((point) => point.join(",")).join(";")}`;

  trainRef.current = train;

  useEffect(() => {
    const container = containerRef.current;
    let active = true;
    setMapError(false);

    if (!container || geometry.length === 0) {
      setMapError(true);
      return undefined;
    }

    void import("leaflet")
      .then((leaflet) => {
        if (!active) {
          return;
        }

        const map = leaflet.map(container, { attributionControl: true, zoomControl: false });
        const resource: LeafletResource = {
          leaflet,
          map,
          routeLayer: null,
          tileLayer: null,
          traveledLayer: null,
          trainMarker: null,
        };
        resourceRef.current = resource;

        try {
          resource.tileLayer = leaflet.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            attribution: "&copy; OpenStreetMap contributors",
            maxZoom: 19,
          });
          resource.tileLayer.addTo(map);
          resource.routeLayer = geometry.length >= 2
            ? leaflet.polyline(geometry, { color: UNTRAVELED_ROUTE_COLOR, opacity: 0.9, weight: 5 })
            : null;
          resource.routeLayer?.addTo(map);
          // Created after the route layer so it draws on top of it.
          resource.traveledLayer = leaflet.polyline([], { color: getLineColor(leg.line_key), opacity: 0.95, weight: 6 });
          resource.traveledLayer.addTo(map);
          const bounds = leaflet.latLngBounds(geometry);

          if (bounds.isValid()) {
            map.fitBounds(bounds, { maxZoom: 15, padding: [24, 24] });
          } else {
            map.setView(geometry[0], 14);
          }

          syncTrainMarker(resource, leg, trainRef.current);
        } catch (error) {
          cleanupResource(resource);
          if (resourceRef.current === resource) {
            resourceRef.current = null;
          }
          throw error;
        }
      })
      .catch(() => {
        if (active) {
          setMapError(true);
        }
      });

    return () => {
      active = false;
      const resource = resourceRef.current;
      resourceRef.current = null;
      if (resource) {
        cleanupResource(resource);
      }
    };
  }, [journeyLegKey, legKey]);

  useEffect(() => {
    const resource = resourceRef.current;
    if (resource) {
      syncTrainMarker(resource, leg, train);
    }
  }, [leg, train]);

  return (
    <section aria-labelledby="live-map-title" className="live-journey-map">
      <h3 id="live-map-title">현재 이동 경로</h3>
      <div
        aria-label="현재 이동 경로 지도"
        className="live-journey-map__canvas"
        ref={containerRef}
        role="img"
      />
      {mapError ? <p className="live-journey-map__fallback" role="status">지도를 표시하지 못했어요. 이동 상태는 계속 안내할게요.</p> : null}
    </section>
  );
}
