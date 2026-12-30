import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import type { SelectableTrain } from "../../lib/trains";
import { LineDiagram } from "./line-diagram";

const stations = [
  { name: "불암산", state: "ahead" as const },
  { name: "상계", state: "current" as const },
  { name: "노원", state: "ahead" as const },
  { name: "창동", state: "ahead" as const },
];
const train = (trainNo: string, track: number, more = {}): SelectableTrain => ({
  trainNo, label: "오이도행", where: "1정거장 전", ahead: false, express: false, track, position: [0, 0], heading: 0, ...more,
});
const top = (element: HTMLElement) => parseFloat(element.style.top);

it("lists the stops in order and marks each one's state", () => {
  render(<LineDiagram color="#00A4E3" stations={[{ name: "가", state: "passed" }, ...stations]} />);
  const items = screen.getAllByRole("listitem");
  expect(items.map((item) => [item.textContent, item.dataset.state])).toEqual([
    ["가", "passed"], ["불암산", "ahead"], ["상계", "current"], ["노원", "ahead"], ["창동", "ahead"],
  ]);
  expect(items[2]).toHaveAttribute("aria-current", "step");
});

it("puts each train between its stops, counted from the current stop", () => {
  render(<LineDiagram color="#00A4E3" stations={stations} trains={[train("a", -0.7), train("b", 1)]} />);
  const [first, second] = screen.getAllByTestId("diagram-car");
  const row = (top(second) - top(first)) / 1.7;
  expect(row).toBeCloseTo(44);
});

it("keeps the names of close trains apart", () => {
  render(<LineDiagram color="#00A4E3" stations={stations} trains={[train("a", 1), train("b", 1.3), train("c", 1.3)]} />);
  const [a, b, c] = screen.getAllByRole("button");
  expect(top(b) - top(a)).toBeGreaterThanOrEqual(44);
  expect(top(c) - top(b)).toBeGreaterThanOrEqual(44);
});

it("selects a train, saying where it is", () => {
  const onSelect = vi.fn();
  const { container } = render(
    <LineDiagram color="#00A4E3" onSelect={onSelect} selected="b" stations={stations} trains={[train("a", -1), train("b", 1)]} />,
  );
  const [a, b] = within(container).getAllByRole("button", { name: "오이도행, 1정거장 전" });
  expect([a, b].map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  fireEvent.click(a);
  expect(onSelect).toHaveBeenCalledWith("a");
});
