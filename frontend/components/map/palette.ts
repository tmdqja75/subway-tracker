import type { Map as MapLibreMap } from "maplibre-gl";

export type MapTheme = "light" | "dark";

export const PALETTE = {
  light: {
    ground: "#E8EDF0", water: "#BCD8E6", green: "#D3E4D3", land: "#E3E9ED", road: "#FFFFFF", casing: "#D5DDE3",
    ink: "#14263B", passed: "#9DB0BF", stop: "#FFFFFF", text: "#5A6B7D",
  },
  dark: {
    ground: "#16212D", water: "#0D3148", green: "#182E2C", land: "#1A2633", road: "#2C3B4A", casing: "#16212D",
    ink: "#F1F5F8", passed: "#56687A", stop: "#F1F5F8", text: "#A3B2C0",
  },
} as const;

/** Quiets the OpenFreeMap "liberty" style down to ground, water, roads and place names. */
export function applyPalette(map: MapLibreMap, theme: MapTheme) {
  const color = PALETTE[theme];
  for (const { id, type } of map.getStyle().layers) {
    if (/building|rail|hatching|boundary|outline/.test(id) || type === "raster"
      || (type === "symbol" && !/place|water_name/.test(id))) {
      map.setLayoutProperty(id, "visibility", "none");
    } else if (type === "symbol") {
      map.setLayoutProperty(id, "text-field", ["coalesce", ["get", "name:ko"], ["get", "name"]]);
      map.setPaintProperty(id, "text-color", color.text);
      map.setPaintProperty(id, "text-halo-color", color.ground);
    } else if (type === "background") {
      map.setPaintProperty(id, "background-color", color.ground);
    } else if (type === "fill") {
      const fill = /park|wood|grass|cemetery/.test(id) ? color.green
        : /^landuse|^landcover/.test(id) ? color.land
          : /^water/.test(id) ? color.water : null;
      if (fill) {
        map.setPaintProperty(id, "fill-color", fill);
      }
    } else if (type === "line") {
      const line = /road|bridge|tunnel/.test(id) ? (/casing/.test(id) ? color.casing : color.road)
        : /^waterway/.test(id) ? color.water : null;
      if (line) {
        map.setPaintProperty(id, "line-color", line);
      }
    }
  }
}
