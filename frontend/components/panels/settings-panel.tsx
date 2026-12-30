"use client";

import { useEffect, useId, useRef, useState } from "react";

import type { MapView, Theme, useDisplaySettings } from "../../hooks/use-display-settings";
import {
  deleteSavedRoute, getAlarmSettings, orderSavedRoutes, putAlarmSettings, renameSavedRoute,
} from "../../lib/api";
import type { AlarmSettings, SavedRoute } from "../../lib/types";
import { NotificationSettings } from "../notification-settings";
import { MenuSheet } from "../ui/action-menu";
import { Button } from "../ui/button";
import { LineBar } from "../ui/line-bar";
import { NameDialog } from "../ui/name-dialog";
import { Switch } from "../ui/switch";

const CHANGE_ERROR = "바꾸지 못했어요. 잠시 후 다시 시도해 주세요.";

const STOPS_BEFORE: [AlarmSettings["stops_before"], string][] = [[1, "1"], [2, "2"], [3, "3"]];
const THEMES: [Theme, string][] = [["auto", "자동"], ["light", "밝게"], ["dark", "어둡게"]];
const MAP_VIEWS: [MapView, string][] = [["tilted", "기울여 보기"], ["flat", "위에서"]];

interface ChoiceProps<T> {
  label: string;
  options: [T, string][];
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}

function Choice<T extends string | number>({ label, options, value, disabled, onChange }: ChoiceProps<T>) {
  const id = useId();
  return (
    <div className="setting">
      <span id={id}>{label}</span>
      <div aria-labelledby={id} className="segments" role="radiogroup">
        {options.map(([option, text]) => (
          <label key={option}>
            <input
              checked={option === value}
              disabled={disabled}
              name={id}
              onChange={() => onChange(option)}
              type="radio"
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

interface SavedRoutesProps {
  routes: SavedRoute[];
  onChange: (routes: SavedRoute[]) => void;
}

function SavedRoutes({ routes, onChange }: SavedRoutesProps) {
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<SavedRoute | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (next: SavedRoute[], request: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    onChange(next);
    try {
      await request();
    } catch {
      onChange(routes);
      setError(CHANGE_ERROR);
    }
    setBusy(false);
  };
  const move = (from: number, by: 1 | -1) => {
    const next = [...routes];
    next.splice(from + by, 0, ...next.splice(from, 1));
    void change(next, () => orderSavedRoutes(next.map((route) => route.id)));
  };

  const index = routes.findIndex((route) => route.id === menuFor);
  const chosen = routes[index];

  return (
    <>
      {routes.length ? (
        <ul aria-label="저장한 경로">
          {routes.map((route) => (
            <li key={route.id}>
              <button
                aria-haspopup="dialog"
                className="setting"
                disabled={busy}
                onClick={() => setMenuFor(route.id)}
                type="button"
              >
                <span>{route.name}</span>
                <LineBar legs={route.itinerary.legs} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="panel__error" role="alert">{error}</p> : null}
      {chosen ? (
        <MenuSheet
          items={[
            { label: "이름 바꾸기", onSelect: () => setRenaming(chosen) },
            { label: "위로", disabled: index === 0, onSelect: () => move(index, -1) },
            { label: "아래로", disabled: index === routes.length - 1, onSelect: () => move(index, 1) },
            {
              label: "삭제",
              danger: true,
              confirm: { title: `${chosen.name} 경로를 삭제할까요?`, action: "삭제하기" },
              onSelect: () => void change(
                routes.filter((route) => route !== chosen), () => deleteSavedRoute(chosen.id),
              ),
            },
          ]}
          label={chosen.name}
          onClose={() => setMenuFor(null)}
        />
      ) : null}
      {renaming ? (
        <NameDialog
          initial={renaming.name}
          onClose={() => setRenaming(null)}
          onSubmit={async (name) => {
            const renamed = await renameSavedRoute(renaming.id, name);
            onChange(routes.map((route) => (route.id === renamed.id ? renamed : route)));
          }}
          title="경로 이름"
        />
      ) : null}
    </>
  );
}

function AlarmTiming() {
  const [alarm, setAlarm] = useState<AlarmSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saved = useRef<AlarmSettings | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const changes = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    getAlarmSettings(controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) {
          saved.current = loaded;
          setAlarm(loaded);
        }
      })
      .catch(() => !controller.signal.aborted && setError("알림 설정을 불러오지 못했어요."));
    return () => controller.abort();
  }, []);

  // One request at a time, in order, so the server ends up with the last choice.
  const save = (change: Partial<AlarmSettings>) => {
    if (!alarm) {
      return;
    }
    const next = { ...alarm, ...change };
    const turn = ++changes.current;
    setAlarm(next);
    setError(null);
    queue.current = queue.current.then(() => putAlarmSettings(next)).then(
      () => { saved.current = next; },
      () => {
        if (turn === changes.current) {
          setAlarm(saved.current);
          setError(CHANGE_ERROR);
        }
      },
    );
  };

  return (
    <>
      <Choice
        disabled={!alarm}
        label="몇 정거장 전"
        onChange={(stops_before) => save({ stops_before })}
        options={STOPS_BEFORE}
        value={alarm?.stops_before ?? 1}
      />
      <div className="setting">
        <span>환승역에서도 받기</span>
        <Switch
          checked={alarm?.include_transfers ?? true}
          disabled={!alarm}
          label="환승역에서도 받기"
          onChange={(include_transfers) => save({ include_transfers })}
        />
      </div>
      {error ? <p className="panel__error" role="alert">{error}</p> : null}
    </>
  );
}

interface SettingsPanelProps {
  /** `null` when they didn't load. */
  routes: SavedRoute[] | null;
  onRoutesChange: (routes: SavedRoute[]) => void;
  onAddRoute: () => void;
  onClose: () => void;
  display: ReturnType<typeof useDisplaySettings>;
}

export function SettingsPanel({ routes, onRoutesChange, onAddRoute, onClose, display }: SettingsPanelProps) {
  return (
    <section aria-label="설정" className="panel panel--full settings">
      <header className="panel__bar">
        <button aria-label="닫기" className="bar-button" onClick={onClose} type="button">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></svg>
        </button>
        <h1>설정</h1>
      </header>

      <h2>저장한 경로</h2>
      <SavedRoutes onChange={onRoutesChange} routes={routes ?? []} />
      <Button onClick={onAddRoute} variant="secondary">경로 추가</Button>

      <h2>하차 알림</h2>
      <NotificationSettings />
      <AlarmTiming />

      <h2>화면</h2>
      <Choice label="테마" onChange={display.setTheme} options={THEMES} value={display.theme} />
      <Choice label="지도" onChange={display.setMapView} options={MAP_VIEWS} value={display.mapView} />
    </section>
  );
}
