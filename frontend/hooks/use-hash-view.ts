"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const VIEWS = ["search", "settings", "add-route"] as const;
export type HashView = (typeof VIEWS)[number] | null;

function currentView(): HashView {
  return VIEWS.find((view) => location.hash === `#${view}`) ?? null;
}

/** The open screen lives in the address so the phone's back gesture closes it. */
export function useHashView() {
  const [view, setView] = useState<HashView>(null);
  const closing = useRef(false);

  useEffect(() => {
    // A reload lands on a view with nothing behind it: start from the map instead.
    if (location.hash) {
      history.replaceState(history.state, "", location.pathname + location.search);
    }
    const sync = () => {
      closing.current = false;
      setView(currentView());
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  const open = useCallback((next: Exclude<HashView, null>) => {
    if (currentView() === next) {
      return;
    }
    history.pushState(null, "", `#${next}`);
    setView(next);
  }, []);

  const close = useCallback(() => {
    // Going back is not instant; a second tap must not leave the app.
    if (closing.current || currentView() === null) {
      return;
    }
    closing.current = true;
    history.back();
  }, []);

  return { view, open, close };
}
