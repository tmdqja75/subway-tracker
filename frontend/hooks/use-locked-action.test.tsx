import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";

import { useLockedAction } from "./use-locked-action";

it("shows a server message only when it is meant for the rider", async () => {
  const { result } = renderHook(() => useLockedAction("a"));
  await act(() => result.current.run(() => Promise.reject(new Error("no active journey")), () => {}));
  expect(result.current.error).toBe("처리하지 못했어요. 잠시 후 다시 시도해 주세요.");
  await act(() => result.current.run(() => Promise.reject(new Error("이미 내렸어요.")), () => {}));
  expect(result.current.error).toBe("이미 내렸어요.");
});
