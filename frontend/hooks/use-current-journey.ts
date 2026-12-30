"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { getCurrentJourney } from "../lib/api";
import type { CurrentJourneyResponse } from "../lib/types";

const IDLE_RETRY_DELAY_MS = 15_000;
// A phone's connection is often still waking up when the app is shown again,
// so a dropped request is tried again before the rider hears about it.
const QUICK_RETRY_DELAYS_MS = [1_000, 3_000];
// Without a limit, a request that never answers would stop the polling.
const REQUEST_TIMEOUT_MS = 8_000;
const JOURNEY_LOAD_ERROR = "여정 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.";

export interface CurrentJourneyState {
  snapshot: CurrentJourneyResponse | null;
  loading: boolean;
  error: string | null;
  /** A refresh that was asked for has neither succeeded nor given up yet. */
  retrying: boolean;
  lastUpdatedAt: number | null;
  refresh: () => void;
}

function pollDelayFor(snapshot: CurrentJourneyResponse): number | null {
  switch (snapshot.state) {
    case "awaiting_board":
      return 15_000;
    case "on_train":
      return 5_000;
    case "pushing":
      return 500;
    case "idle":
    case "completed":
    case "push_failed":
      return null;
  }
}

/**
 * Reads the backend-authoritative active journey and polls only while its returned state is active.
 * A manual refresh replaces any older request, so stale responses cannot overwrite newer UI state.
 */
export function useCurrentJourney(): CurrentJourneyState {
  const [snapshot, setSnapshot] = useState<CurrentJourneyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const mountedRef = useRef(false);
  const requestControllerRef = useRef<AbortController | null>(null);
  const requestSequenceRef = useRef(0);
  const snapshotRef = useRef<CurrentJourneyResponse | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const failuresRef = useRef(0);
  const loadRef = useRef<() => void>(() => undefined);

  const clearScheduledRefresh = useCallback(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const load = useCallback(() => {
    if (!mountedRef.current) {
      return;
    }

    clearScheduledRefresh();
    requestControllerRef.current?.abort();

    const controller = new AbortController();
    const requestSequence = ++requestSequenceRef.current;
    requestControllerRef.current = controller;
    setLoading(true);
    const requestTimeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    const isCurrentRequest = () =>
      mountedRef.current && requestSequence === requestSequenceRef.current;

    const scheduleLoad = (delay: number | null) => {
      if (delay === null) {
        return;
      }
      timeoutRef.current = window.setTimeout(() => {
        timeoutRef.current = null;
        loadRef.current();
      }, delay);
    };

    void getCurrentJourney(controller.signal)
      .then((nextSnapshot) => {
        if (!isCurrentRequest()) {
          return;
        }

        snapshotRef.current = nextSnapshot;
        setSnapshot(nextSnapshot);
        failuresRef.current = 0;
        setLoading(false);
        setError(null);
        setRetrying(false);
        setLastUpdatedAt(Date.now());
        scheduleLoad(pollDelayFor(nextSnapshot));
      })
      .catch(() => {
        if (!isCurrentRequest()) {
          return;
        }

        setLoading(false);
        const quickRetryDelay = QUICK_RETRY_DELAYS_MS[failuresRef.current];
        failuresRef.current += 1;
        if (quickRetryDelay !== undefined) {
          scheduleLoad(quickRetryDelay);
          return;
        }
        setError(JOURNEY_LOAD_ERROR);
        setRetrying(false);
        scheduleLoad(
          (snapshotRef.current && pollDelayFor(snapshotRef.current)) ?? IDLE_RETRY_DELAY_MS,
        );
      })
      .finally(() => {
        window.clearTimeout(requestTimeout);
        if (requestControllerRef.current === controller) {
          requestControllerRef.current = null;
        }
      });
  }, [clearScheduledRefresh]);

  loadRef.current = load;

  const refresh = useCallback(() => {
    failuresRef.current = 0;
    setRetrying(true);
    load();
  }, [load]);

  useEffect(() => {
    mountedRef.current = true;
    refresh();
    // Phones pause timers while locked, so what is on screen may be old.
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      mountedRef.current = false;
      requestSequenceRef.current += 1;
      clearScheduledRefresh();
      requestControllerRef.current?.abort();
      requestControllerRef.current = null;
    };
  }, [clearScheduledRefresh, refresh]);

  return { snapshot, loading, error, retrying, lastUpdatedAt, refresh };
}
