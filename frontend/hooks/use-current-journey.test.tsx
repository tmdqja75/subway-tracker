import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getCurrentJourney } from "../lib/api";
import type { CurrentJourneyResponse } from "../lib/types";
import {
  activeJourneySnapshot,
  idleJourneySnapshot,
  pushFailedJourneySnapshot,
} from "../test/fixtures";
import { useCurrentJourney } from "./use-current-journey";

vi.mock("../lib/api", () => ({
  getCurrentJourney: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, reject, resolve };
}

function snapshotFor(
  state: "awaiting_board" | "on_train" | "pushing" | "completed" | "push_failed",
): CurrentJourneyResponse {
  switch (state) {
    case "awaiting_board":
      return {
        ...activeJourneySnapshot,
        state,
        train: null,
        tracking_mode: null,
        transfer: null,
      };
    case "on_train":
      return activeJourneySnapshot;
    case "pushing":
    case "completed":
      return {
        ...activeJourneySnapshot,
        state,
        transfer: {
          sent_points: 2,
          total_points: 4,
          remaining_points: 2,
          progress_percent: 50,
        },
      };
    case "push_failed":
      return pushFailedJourneySnapshot;
  }
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("useCurrentJourney", () => {
  it("loads the authoritative current-journey snapshot immediately on mount", async () => {
    const request = deferred<CurrentJourneyResponse>();
    vi.mocked(getCurrentJourney).mockReturnValue(request.promise);

    const { result } = renderHook(() => useCurrentJourney());

    expect(result.current.loading).toBe(true);
    expect(result.current.snapshot).toBeNull();
    expect(getCurrentJourney).toHaveBeenCalledWith(expect.any(AbortSignal));

    await act(async () => {
      request.resolve(idleJourneySnapshot);
      await Promise.resolve();
    });

    expect(result.current).toMatchObject({
      snapshot: idleJourneySnapshot,
      loading: false,
      error: null,
    });
  });

  it("uses the returned state to schedule awaiting-board, on-train, and pushing refreshes", async () => {
    vi.useFakeTimers();
    vi.mocked(getCurrentJourney)
      .mockResolvedValueOnce(snapshotFor("awaiting_board"))
      .mockResolvedValueOnce(snapshotFor("on_train"))
      .mockResolvedValueOnce(snapshotFor("pushing"))
      .mockResolvedValueOnce(snapshotFor("completed"));

    renderHook(() => useCurrentJourney());
    await flushPromises();
    expect(getCurrentJourney).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(4);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["idle", idleJourneySnapshot],
    ["completed", snapshotFor("completed")],
    ["push_failed", snapshotFor("push_failed")],
  ] as const)("does not continue polling for terminal %s snapshots", async (_state, snapshot) => {
    vi.useFakeTimers();
    vi.mocked(getCurrentJourney).mockResolvedValue(snapshot);

    renderHook(() => useCurrentJourney());
    await flushPromises();
    expect(getCurrentJourney).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getCurrentJourney).toHaveBeenCalledTimes(1);
  });

  it("aborts and sequences a superseded refresh so the newest result wins", async () => {
    const first = deferred<CurrentJourneyResponse>();
    const second = deferred<CurrentJourneyResponse>();
    vi.mocked(getCurrentJourney).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useCurrentJourney());
    const firstSignal = vi.mocked(getCurrentJourney).mock.calls[0][0]!;

    await act(async () => {
      result.current.refresh();
    });
    const secondSignal = vi.mocked(getCurrentJourney).mock.calls[1][0]!;
    expect(firstSignal.aborted).toBe(true);
    expect(secondSignal.aborted).toBe(false);

    await act(async () => {
      second.resolve(snapshotFor("on_train"));
      await Promise.resolve();
    });
    expect(result.current.snapshot).toEqual(snapshotFor("on_train"));

    await act(async () => {
      first.resolve(idleJourneySnapshot);
      await Promise.resolve();
    });
    expect(result.current.snapshot).toEqual(snapshotFor("on_train"));
  });

  it("aborts the in-flight request on unmount and ignores its later rejection", async () => {
    const request = deferred<CurrentJourneyResponse>();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(getCurrentJourney).mockReturnValue(request.promise);
    const { unmount } = renderHook(() => useCurrentJourney());
    const signal = vi.mocked(getCurrentJourney).mock.calls[0][0]!;

    unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => {
      request.reject(new Error("offline"));
      await Promise.resolve();
    });
    expect(consoleError).not.toHaveBeenCalled();
  });

  /** Like fetch: never answers, and rejects once its signal is aborted. */
  const hang = (signal?: AbortSignal) =>
    new Promise<CurrentJourneyResponse>((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason));
    });
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const message = "여정 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.";

  it.each([
    ["on_train", snapshotFor("on_train")],
    ["idle", idleJourneySnapshot],
  ] as const)("recovers from one dropped request without an error (%s)", async (_state, snapshot) => {
    vi.useFakeTimers();
    vi.mocked(getCurrentJourney).mockReset().mockResolvedValueOnce(snapshot)
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValue(snapshot);
    const { result } = renderHook(() => useCurrentJourney());
    await pass(0);
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(0);
    expect(getCurrentJourney).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ snapshot, error: null });
    await pass(1_000);
    expect(getCurrentJourney).toHaveBeenCalledTimes(3);
    expect(result.current).toMatchObject({ snapshot, error: null, retrying: false });
  });

  it("reports an error after two quick retries, keeps the snapshot, and clears itself even when idle", async () => {
    vi.useFakeTimers();
    vi.mocked(getCurrentJourney).mockReset().mockResolvedValueOnce(idleJourneySnapshot)
      .mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useCurrentJourney());
    await pass(0);
    act(() => result.current.refresh());
    await pass(3_999);
    expect(result.current.error).toBeNull();
    await pass(1);
    expect(result.current).toMatchObject({ snapshot: idleJourneySnapshot, error: message, retrying: false });

    vi.mocked(getCurrentJourney).mockResolvedValue(idleJourneySnapshot);
    await pass(15_000);
    expect(result.current.error).toBeNull();
  });

  it("replaces a request that hangs without an error", async () => {
    vi.useFakeTimers();
    vi.mocked(getCurrentJourney).mockReset().mockResolvedValueOnce(snapshotFor("on_train"))
      .mockImplementationOnce(hang).mockResolvedValue(snapshotFor("on_train"));
    const { result } = renderHook(() => useCurrentJourney());
    await pass(0);
    act(() => result.current.refresh());
    await pass(8_999);
    expect(getCurrentJourney).toHaveBeenCalledTimes(2);
    await pass(1);
    expect(getCurrentJourney).toHaveBeenCalledTimes(3);
    expect(result.current).toMatchObject({ error: null, retrying: false });
  });

  it("says it is trying from the tap until the answer or the next failure", async () => {
    vi.useFakeTimers();
    vi.mocked(getCurrentJourney).mockReset().mockImplementation(hang);
    const { result } = renderHook(() => useCurrentJourney());
    const untilError = 8_000 + 1_000 + 8_000 + 3_000 + 8_000;
    await pass(untilError - 1);
    expect(result.current.error).toBeNull();
    await pass(1);
    expect(result.current).toMatchObject({ error: message, retrying: false });
    act(() => result.current.refresh());
    expect(result.current).toMatchObject({ error: message, retrying: true });
    await pass(untilError);
    expect(result.current).toMatchObject({ error: message, retrying: false });
  });

  it("asks at once when the page is shown again, but not when it is hidden", async () => {
    vi.useFakeTimers();
    vi.mocked(getCurrentJourney).mockResolvedValue(activeJourneySnapshot);
    const visibility = vi.spyOn(document, "visibilityState", "get");
    const { unmount } = renderHook(() => useCurrentJourney());
    await flushPromises();

    const turn = async (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
      await flushPromises();
    };
    await turn("hidden");
    expect(getCurrentJourney).toHaveBeenCalledTimes(1);
    await turn("visible");
    expect(getCurrentJourney).toHaveBeenCalledTimes(2);
    unmount();
    await turn("visible");
    expect(getCurrentJourney).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
  });
});
