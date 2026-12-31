import { expect, it } from "vitest";

import { placeLabels, type LabelBox } from "./labels";

const box = (id: string, y: number, priority: number, x = 100): LabelBox => ({ id, x, y, width: 60, height: 20, priority });

it("puts a lone label on the left", () => {
  expect(placeLabels([box("a", 0, 1)], 8)).toEqual({ a: "left" });
});

it("moves the less important of two colliding labels to the right", () => {
  expect(placeLabels([box("a", 0, 1), box("b", 10, 2)], 8)).toEqual({ b: "left", a: "right" });
});

it("hides a third label that fits nowhere, never the most important", () => {
  const boxes = [box("a", 0, 1), box("b", 5, 3), box("c", 10, 2)];
  expect(placeLabels(boxes, 8)).toEqual({ b: "left", c: "right", a: "hidden" });
});

it("gives the same answer in any order", () => {
  const boxes = [box("a", 0, 1), box("b", 5, 1), box("c", 10, 1), box("d", 60, 1)];
  expect(placeLabels([...boxes].reverse(), 8)).toEqual(placeLabels(boxes, 8));
});

it("keeps labels on the screen when a side has room", () => {
  expect(placeLabels([box("a", 0, 1, 40)], 8, 390)).toEqual({ a: "right" });
  expect(placeLabels([box("a", 0, 1, 380)], 8, 390)).toEqual({ a: "left" });
});

it("still shows the most important label when neither side fits the screen", () => {
  expect(placeLabels([box("a", 0, 1, 40)], 8, 80)).toEqual({ a: "left" });
});
