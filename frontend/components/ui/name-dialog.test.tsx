import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { NameDialog } from "./name-dialog";

const field = () => screen.getByRole("textbox", { name: "경로 이름" });
const save = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "저장" })); });

it("hands over a trimmed name of up to 20 characters, then closes", async () => {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<NameDialog onClose={onClose} onSubmit={onSubmit} title="경로 이름" />);
  expect(field()).toHaveAttribute("maxlength", "20");
  await save();
  expect(onSubmit).not.toHaveBeenCalled();

  fireEvent.change(field(), { target: { value: " 출근 " } });
  await save();
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("출근");
  expect(onClose).toHaveBeenCalled();
});

it("starts from the current name and stays open when saving fails", async () => {
  const onSubmit = vi.fn().mockRejectedValue(new Error("offline"));
  const onClose = vi.fn();
  render(<NameDialog initial="퇴근" onClose={onClose} onSubmit={onSubmit} title="경로 이름" />);
  expect(field()).toHaveValue("퇴근");
  await save();
  expect(screen.getByRole("alert")).toHaveTextContent("저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
});

it("closes without saving", () => {
  const onClose = vi.fn();
  render(<NameDialog onClose={onClose} onSubmit={vi.fn()} title="경로 이름" />);
  fireEvent.click(screen.getByRole("button", { name: "돌아가기" }));
  expect(onClose).toHaveBeenCalled();
});
