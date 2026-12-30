import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { StationSign } from "./station-sign";

const sign = { prev: "성신여대입구", center: "한성대입구", next: "혜화", color: "#00A4E3" };

it("shows the stop between its neighbours", () => {
  render(<StationSign {...sign} />);
  for (const name of ["성신여대입구", "한성대입구", "혜화"]) {
    expect(screen.getByText(name)).toBeInTheDocument();
  }
  expect(screen.queryByRole("button")).toBeNull();
});

it("opens and closes the stop list from the centre name", () => {
  const onToggle = vi.fn();
  const { rerender } = render(<StationSign {...sign} expanded={false} onToggle={onToggle} />);
  const center = screen.getByRole("button", { name: "한성대입구" });
  expect(center).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(center);
  expect(onToggle).toHaveBeenCalledTimes(1);
  rerender(<StationSign {...sign} expanded onToggle={onToggle} />);
  expect(center).toHaveAttribute("aria-expanded", "true");
});

it("leaves the ends of the line empty", () => {
  render(<StationSign {...sign} next={null} prev={null} />);
  expect(screen.queryByText("null")).toBeNull();
});
