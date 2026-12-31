import { describe, expect, it } from "vitest";

import { getLineColor, LINE_COLOR_FALLBACK, LINE_COLORS, lineLabel, shortLineLabel, textOnLine } from "./line-colors";

describe("getLineColor", () => {
  it("resolves exact line_key values used by legs", () => {
    expect(getLineColor("2호선")).toBe(LINE_COLORS["2호선"]);
    expect(getLineColor("GTX-A")).toBe(LINE_COLORS["GTX-A"]);
    expect(getLineColor("경의중앙선")).toBe(LINE_COLORS["경의중앙선"]);
  });

  it("normalizes station-registry suffixes and formatting", () => {
    expect(getLineColor("9호선(연장)")).toBe(LINE_COLORS["9호선"]);
    expect(getLineColor("7호선(인천)")).toBe(LINE_COLORS["7호선"]);
    expect(getLineColor("신분당선(연장2)")).toBe(LINE_COLORS["신분당선"]);
    expect(getLineColor("공항철도1호선")).toBe(LINE_COLORS["공항철도"]);
    expect(getLineColor("수도권 광역급행철도")).toBe(LINE_COLORS["GTX-A"]);
  });

  it("maps legacy Korail corridor names to their branded line", () => {
    expect(getLineColor("분당선")).toBe(LINE_COLORS["수인분당선"]);
    expect(getLineColor("수인선")).toBe(LINE_COLORS["수인분당선"]);
    expect(getLineColor("경인선")).toBe(LINE_COLORS["1호선"]);
    expect(getLineColor("경부선")).toBe(LINE_COLORS["1호선"]);
    expect(getLineColor("경원선")).toBe(LINE_COLORS["1호선"]);
    expect(getLineColor("장항선")).toBe(LINE_COLORS["1호선"]);
    expect(getLineColor("일산선")).toBe(LINE_COLORS["3호선"]);
    expect(getLineColor("안산선")).toBe(LINE_COLORS["4호선"]);
    expect(getLineColor("과천선")).toBe(LINE_COLORS["4호선"]);
    expect(getLineColor("진접선")).toBe(LINE_COLORS["4호선"]);
    expect(getLineColor("별내선")).toBe(LINE_COLORS["8호선"]);
  });

  it("falls back to the neutral color for null and unresearched systems", () => {
    expect(getLineColor(null)).toBe(LINE_COLOR_FALLBACK);
    expect(getLineColor("인천1호선")).toBe(LINE_COLOR_FALLBACK);
    expect(getLineColor("김포골드라인")).toBe(LINE_COLOR_FALLBACK);
  });
});

it("tells Busan's lines from Seoul's", () => {
  expect(getLineColor("부산1호선")).toBe("#F66130");
  expect(getLineColor("부산1호선")).not.toBe(getLineColor("1호선"));
  const busan = ["부산1호선", "부산2호선", "부산3호선", "부산4호선", "동해선", "부산김해경전철"];
  expect(new Set(busan.map(getLineColor)).size).toBe(6);
  expect(busan.map(getLineColor)).not.toContain(LINE_COLOR_FALLBACK);
  expect(busan.map(shortLineLabel)).toEqual(["1", "2", "3", "4", "동해", "김해"]);
  expect(["부산1호선", "동해선", "부산김해경전철"].map(lineLabel)).toEqual(["부산1", "동해", "부산김해경전철"]);
});

describe("shortLineLabel", () => {
  it("abbreviates numbered and named lines", () => {
    expect(shortLineLabel("2호선")).toBe("2");
    expect(shortLineLabel("9호선(연장)")).toBe("9");
    expect(shortLineLabel("GTX-A")).toBe("GTX");
    expect(shortLineLabel("경인선")).toBe("1");
    expect(shortLineLabel("분당선")).toBe("수인");
    expect(shortLineLabel(null)).toBe("?");
  });
});

describe("lineLabel", () => {
  it("names the whole line without 호선 or 선", () => {
    expect(lineLabel("2호선")).toBe("2");
    expect(lineLabel("수인분당선")).toBe("수인분당");
    expect(lineLabel("공항철도")).toBe("공항철도");
    expect(lineLabel("GTX-A")).toBe("GTX-A");
  });

  it("reads Tmap's names for lines without live positions", () => {
    expect(lineLabel("신림선")).toBe("신림");
    expect(lineLabel("KTX산천:용산-서울")).toBe("KTX산천");
  });
});

describe("textOnLine", () => {
  it("keeps the signs' white text wherever it stays readable", () => {
    for (const color of ["#00A4E3", "#0052A4", "#00A84D", "#EF7C1C"]) {
      expect(textOnLine(color), color).toBe("#FFFFFF");
    }
  });

  it("switches to ink on pale lines", () => {
    for (const color of ["#F5A200", "#77C4A3", "#B0CE18"]) {
      expect(textOnLine(color), color).toBe("#14263B");
    }
  });
});
