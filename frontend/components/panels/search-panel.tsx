"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";

import { riderMessage, useLockedAction } from "../../hooks/use-locked-action";
import { addSavedRoute, getRouteHistory, searchRoutes, startJourney } from "../../lib/api";
import type { Itinerary, RouteHistoryItem, SavedRoute, Station } from "../../lib/types";
import { StationAutocomplete } from "../station-autocomplete";
import { Button } from "../ui/button";
import { LineNameBadge } from "../ui/line-badge";
import { NameDialog } from "../ui/name-dialog";
import { START_ERROR } from "./home-panel";

const MAX_VIAS = 3;
const SEARCH_ERROR = "경로를 찾지 못했어요. 잠시 후 다시 시도해 주세요.";

interface Stop {
  key: number;
  value: string;
  station: Station | null;
}

const START = 0;
const END = 1;
const blank = (key: number): Stop => ({ key, value: "", station: null });
const picked = (key: number, station: Station): Stop => ({ key, value: station.name, station });
const minutes = (seconds: number) => `${Math.ceil(seconds / 60)}분`;

interface SearchPanelProps {
  /** `save` only names and saves a result; it never starts a ride. */
  mode: "start" | "save";
  onStarted: () => void;
  onSaved: (route: SavedRoute) => void;
  onClose: () => void;
}

export function SearchPanel({ mode, onStarted, onSaved, onClose }: SearchPanelProps) {
  // In travel order: start, vias, end.
  const [stops, setStops] = useState<Stop[]>([blank(START), blank(END)]);
  const nextKey = useRef(2);
  const [recent, setRecent] = useState<RouteHistoryItem[]>([]);
  const [results, setResults] = useState<Itinerary[] | null>(null);
  const [checked, setChecked] = useState(false); // blank start or end is pointed out after the first try
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [naming, setNaming] = useState<Itinerary | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const { run, locked, error: startError } = useLockedAction("");

  useEffect(() => {
    const controller = new AbortController();
    getRouteHistory(controller.signal)
      .then((history) => !controller.signal.aborted && setRecent(history.recent.slice(0, 5)))
      .catch(() => {}); // a shortcut only; typing still works
    return () => {
      controller.abort();
      controllerRef.current?.abort();
    };
  }, []);

  const change = (next: (stops: Stop[]) => Stop[]) => {
    setStops(next);
    setResults(null);
    setSearchError(null);
  };
  const edit = (key: number, patch: Partial<Stop>) =>
    change((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const [start, ...rest] = stops.map(({ value, station }) => ({ name: value.trim(), station_id: station?.station_id }));
    const end = rest.pop()!;
    setChecked(true);
    if (searching || !start.name || !end.name) {
      return;
    }
    const vias = rest.filter((via) => via.name).map(({ name, station_id }) => ({ name, ...(station_id ? { station_id } : {}) }));
    const controller = controllerRef.current = new AbortController();
    setSearching(true);
    setSearchError(null);
    setResults(null);
    try {
      const found = await searchRoutes({
        start: start.name,
        end: end.name,
        ...(start.station_id ? { start_id: start.station_id } : {}),
        ...(end.station_id ? { end_id: end.station_id } : {}),
        ...(vias.length ? { vias } : {}),
      }, controller.signal);
      if (!controller.signal.aborted) {
        setResults(found);
        setSearchError(found.length ? null : SEARCH_ERROR);
      }
    } catch (reason: unknown) {
      if (!controller.signal.aborted) {
        setSearchError(riderMessage(reason, SEARCH_ERROR));
      }
    }
    if (!controller.signal.aborted) {
      setSearching(false);
    }
  };

  const choose = (itinerary: Itinerary) => {
    if (mode === "save") {
      setNaming(itinerary);
    } else {
      void run((signal) => startJourney({ itinerary }, signal), onStarted, () => START_ERROR);
    }
  };

  const vias = stops.length - 2;
  const error = searchError ?? startError;

  return (
    <section aria-label={mode === "save" ? "경로 추가" : "경로 찾기"} className="panel panel--full">
      <header className="panel__bar">
        <button aria-label="닫기" className="bar-button" onClick={onClose} type="button">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
      </header>
      <form className="search-form" noValidate onSubmit={submit}>
        {stops.map((stop, index) => {
          const label = stop.key === START ? "출발역" : stop.key === END ? "도착역" : `경유역 ${index}`;
          const isVia = stop.key !== START && stop.key !== END;
          return (
            <div className="search-form__stop" key={stop.key}>
              <StationAutocomplete
                disabled={searching}
                id={`stop-${stop.key}`}
                label={label}
                onStationSelect={(station) => edit(stop.key, { station })}
                onValueChange={(value) => edit(stop.key, { value })}
                placeholder="역 이름"
                required={!isVia}
                selectedStation={stop.station}
                validationError={checked && !isVia && !stop.value.trim() ? `${label}을 입력해 주세요.` : undefined}
                value={stop.value}
              />
              {isVia ? (
                <button
                  aria-label={`${label} 삭제`}
                  className="bar-button"
                  disabled={searching}
                  onClick={() => change((rows) => rows.filter((row) => row.key !== stop.key))}
                  type="button"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" /></svg>
                </button>
              ) : null}
            </div>
          );
        })}
        <div className="panel__actions">
          <Button disabled={searching} type="submit">{searching ? "경로를 찾는 중" : "경로 찾기"}</Button>
          {vias < MAX_VIAS ? (
            <Button
              disabled={searching}
              onClick={() => {
                const via = blank(nextKey.current++);
                change((rows) => [...rows.slice(0, -1), via, rows[rows.length - 1]]);
              }}
              variant="secondary"
            >
              경유역 추가
            </Button>
          ) : null}
        </div>
      </form>
      {error ? <p className="panel__error" role="alert">{error}</p> : null}
      {results ? (
        <ul aria-label="찾은 경로" className="route-rows">
          {results.map((itinerary, index) => (
            <li key={index}>
              <button className="route-row" disabled={locked} onClick={() => choose(itinerary)} type="button">
                <span className="route-row__text">
                  <b>{minutes(itinerary.total_time)}</b>
                  <span>{itinerary.transfer_count ? `환승 ${itinerary.transfer_count}회` : "환승 없음"}</span>
                </span>
                <span className="route-row__legs">
                  {itinerary.legs.map((leg, i) => (
                    <span key={i}>
                      <LineNameBadge line={leg.line_key ?? leg.route} />
                      <span>{leg.start_name}</span>
                      <span>{minutes(leg.section_time)}</span>
                    </span>
                  ))}
                </span>
              </button>
              {mode === "start" ? (
                <button
                  aria-label={`${minutes(itinerary.total_time)} 경로 저장`}
                  className="bar-button"
                  disabled={locked}
                  onClick={() => setNaming(itinerary)}
                  type="button"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24">
                    <path d="M7 4h10v16l-5-4-5 4z" />
                  </svg>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : searching ? null : (
        <ul aria-label="최근 경로" className="recent-rows">
          {recent.map(({ start, end }) => (
            <li key={`${start.station_id}-${end.station_id}`}>
              <button onClick={() => change(() => [picked(START, start), picked(END, end)])} type="button">
                {start.name}에서 {end.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {naming ? (
        <NameDialog
          onClose={() => setNaming(null)}
          onSubmit={async (name) => onSaved(await addSavedRoute(name, naming))}
          title="경로 이름"
        />
      ) : null}
    </section>
  );
}
