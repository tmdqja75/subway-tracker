import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { ActionMenu } from "./action-menu";

const missed = vi.fn();
const cancel = vi.fn();
const items = [
  { label: "다른 열차를 탔어요", onSelect: missed },
  { label: "여정 취소", danger: true, confirm: { title: "여정을 취소할까요?", action: "취소하기" }, onSelect: cancel },
];
const open = () => fireEvent.click(screen.getByRole("button", { name: "더 보기" }));

beforeEach(() => vi.clearAllMocks());

it("stays closed until asked, then runs a plain action at once", () => {
  render(<ActionMenu items={items} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  open();
  fireEvent.click(screen.getByRole("button", { name: "다른 열차를 탔어요" }));
  expect(missed).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("asks before a risky action", () => {
  render(<ActionMenu items={items} />);
  open();
  fireEvent.click(screen.getByRole("button", { name: "여정 취소" }));
  expect(cancel).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "여정을 취소할까요?" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "다른 열차를 탔어요" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "돌아가기" }));
  expect(cancel).not.toHaveBeenCalled();
  open();
  expect(screen.getByRole("button", { name: "다른 열차를 탔어요" })).toBeInTheDocument(); // starts over

  fireEvent.click(screen.getByRole("button", { name: "여정 취소" }));
  fireEvent.click(screen.getByRole("button", { name: "취소하기" }));
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("closes with a tap outside, and can't open while disabled", () => {
  const { rerender } = render(<ActionMenu items={items} />);
  open();
  fireEvent.click(screen.getByRole("dialog"));
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(<ActionMenu disabled items={items} />);
  expect(screen.getByRole("button", { name: "더 보기" })).toBeDisabled();
});
