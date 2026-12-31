"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const ACTION_ERROR = "처리하지 못했어요. 잠시 후 다시 시도해 주세요.";

/** Server messages in Korean are written for the rider; the rest are not. */
export function riderMessage(reason: unknown, fallback = ACTION_ERROR): string {
  return reason instanceof Error && /[가-힣]/.test(reason.message) ? reason.message : fallback;
}

/**
 * Runs one server action at a time. After a success it stays locked until
 * `resetKey` changes, so a slow refresh can't invite a second tap; after a
 * failure it unlocks and reports why.
 */
export function useLockedAction(resetKey: string) {
  const [state, setState] = useState<"ready" | "running" | "done">("ready");
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const blocked = useRef(false); // state updates too late to stop a double tap

  useEffect(() => {
    blocked.current = false;
    setState("ready");
    setError(null);
    return () => controllerRef.current?.abort();
  }, [resetKey]);

  const run = useCallback(async (
    action: (signal: AbortSignal) => Promise<unknown>,
    onSuccess: () => void,
    explain: (reason: unknown) => string = riderMessage,
  ) => {
    if (blocked.current) {
      return;
    }
    blocked.current = true;
    const controller = new AbortController();
    controllerRef.current = controller;
    setState("running");
    setError(null);
    try {
      await action(controller.signal);
      if (!controller.signal.aborted) {
        setState("done");
        onSuccess();
      }
    } catch (reason: unknown) {
      if (!controller.signal.aborted) {
        blocked.current = false;
        setState("ready");
        setError(explain(reason));
      }
    }
  }, []);

  return { run, locked: state !== "ready", succeeded: state === "done", error };
}
