import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useDisplaySettings } from "../../hooks/use-display-settings";
import {
  deleteSavedRoute, getAlarmSettings, orderSavedRoutes, putAlarmSettings, renameSavedRoute,
} from "../../lib/api";
import type { AlarmSettings, SavedRoute } from "../../lib/types";
import { savedRoute } from "../../test/fixtures";
import { SettingsPanel } from "./settings-panel";

vi.mock("../../lib/api", async (original) => ({
  ...await original<typeof import("../../lib/api")>(),
  deleteSavedRoute: vi.fn(),
  getAlarmSettings: vi.fn(),
  orderSavedRoutes: vi.fn(),
  putAlarmSettings: vi.fn(),
  renameSavedRoute: vi.fn(),
}));

const routes: SavedRoute[] = [savedRoute, { ...savedRoute, id: 8, name: "퇴근" }, { ...savedRoute, id: 9, name: "본가" }];
const calls = { onAddRoute: vi.fn(), onClose: vi.fn() };

function Page({ initial = routes }: { initial?: SavedRoute[] | null }) {
  const [list, setList] = useState(initial);
  return <SettingsPanel display={useDisplaySettings()} onRoutesChange={setList} routes={list} {...calls} />;
}
async function open(initial?: SavedRoute[] | null) {
  render(<Page initial={initial} />);
  await act(async () => {});
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tap = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
const pick = (name: string) => act(async () => { fireEvent.click(screen.getByRole("radio", { name })); });
const names = () => within(screen.getByRole("list", { name: "저장한 경로" })).getAllByRole("button").map((row) => row.textContent);

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.mocked(getAlarmSettings).mockResolvedValue({ stops_before: 1, include_transfers: true });
  vi.mocked(putAlarmSettings).mockImplementation(async (settings) => settings);
  vi.mocked(orderSavedRoutes).mockResolvedValue([]);
  vi.mocked(renameSavedRoute).mockImplementation(async (id, name) => ({ ...savedRoute, id, name }));
  vi.mocked(deleteSavedRoute).mockResolvedValue({ ok: true });
});

it("groups the settings and closes", async () => {
  await open();
  expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
    "설정", "저장한 경로", "하차 알림", "화면",
  ]);
  expect(screen.getByText("이 브라우저는 알림을 지원하지 않아요.")).toBeInTheDocument();
  await tap("닫기");
  expect(calls.onClose).toHaveBeenCalledTimes(1);
});

describe("saved routes", () => {
  it("moves a route, but not past the ends", async () => {
    await open();
    await tap(/^출근/);
    expect(button("위로")).toBeDisabled();
    await tap("아래로");
    expect(names()).toEqual(["퇴근", "출근", "본가"]);
    expect(orderSavedRoutes).toHaveBeenCalledExactlyOnceWith([8, 7, 9]);
    await tap(/^본가/);
    expect(button("아래로")).toBeDisabled();
  });

  it("renames a route", async () => {
    await open();
    await tap(/^퇴근/);
    await tap("이름 바꾸기");
    expect(screen.getByRole("textbox", { name: "경로 이름" })).toHaveValue("퇴근");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "집으로" } });
    await tap("저장");
    expect(renameSavedRoute).toHaveBeenCalledExactlyOnceWith(8, "집으로");
    expect(names()).toEqual(["출근", "집으로", "본가"]);
  });

  it("asks before deleting", async () => {
    await open();
    await tap(/^퇴근/);
    await tap("삭제");
    expect(deleteSavedRoute).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "퇴근 경로를 삭제할까요?" })).toBeInTheDocument();
    await tap("삭제하기");
    expect(deleteSavedRoute).toHaveBeenCalledExactlyOnceWith(8);
    expect(names()).toEqual(["출근", "본가"]);
  });

  it("puts the list back when a change fails", async () => {
    vi.mocked(orderSavedRoutes).mockRejectedValue(new Error("offline"));
    vi.mocked(deleteSavedRoute).mockRejectedValue(new Error("offline"));
    await open();
    await tap(/^출근/);
    await tap("아래로");
    expect(names()).toEqual(["출근", "퇴근", "본가"]);
    expect(screen.getByRole("alert")).toHaveTextContent("바꾸지 못했어요. 잠시 후 다시 시도해 주세요.");
    await tap(/^출근/);
    await tap("삭제");
    await tap("삭제하기");
    expect(names()).toEqual(["출근", "퇴근", "본가"]);
  });

  it("adds a route through search, even when the list didn't load", async () => {
    await open(null);
    await tap("경로 추가");
    expect(calls.onAddRoute).toHaveBeenCalledTimes(1);
  });
});

describe("the get-off alarm", () => {
  const transfers = () => screen.getByRole("switch", { name: "환승역에서도 받기" });

  it("shows and saves when it fires", async () => {
    vi.mocked(getAlarmSettings).mockResolvedValue({ stops_before: 2, include_transfers: false });
    await open();
    expect(screen.getByRole("radiogroup", { name: "몇 정거장 전" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "2" })).toBeChecked();
    expect(transfers()).not.toBeChecked();
    await pick("3");
    await act(async () => { fireEvent.click(transfers()); });
    expect(vi.mocked(putAlarmSettings).mock.calls.map((call) => call[0])).toEqual([
      { stops_before: 3, include_transfers: false }, { stops_before: 3, include_transfers: true },
    ]);
    expect(transfers()).toBeChecked();
  });

  it("goes back when saving fails", async () => {
    vi.mocked(putAlarmSettings).mockRejectedValue(new Error("offline"));
    await open();
    await pick("3");
    expect(screen.getByRole("radio", { name: "1" })).toBeChecked();
    expect(screen.getByRole("alert")).toHaveTextContent("바꾸지 못했어요. 잠시 후 다시 시도해 주세요.");
  });

  it("sends quick changes one after another, so the last one wins", async () => {
    const finish: Array<() => void> = [];
    vi.mocked(putAlarmSettings).mockImplementation((settings) =>
      new Promise<AlarmSettings>((resolve) => finish.push(() => resolve(settings))));
    await open();
    await pick("2");
    await pick("3");
    expect(putAlarmSettings).toHaveBeenCalledTimes(1);
    await act(async () => finish[0]());
    expect(vi.mocked(putAlarmSettings).mock.lastCall![0].stops_before).toBe(3);
    await act(async () => finish[1]());
    expect(screen.getByRole("radio", { name: "3" })).toBeChecked();
  });

  it("can't be changed before it is known", async () => {
    vi.mocked(getAlarmSettings).mockRejectedValue(new Error("offline"));
    await open();
    expect(screen.getByRole("radio", { name: "1" })).toBeDisabled();
    expect(transfers()).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("알림 설정을 불러오지 못했어요.");
  });
});

it("changes the look at once", async () => {
  await open();
  expect(screen.getByRole("radio", { name: "자동" })).toBeChecked();
  await pick("어둡게");
  await pick("위에서");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(JSON.parse(localStorage.getItem("display")!)).toEqual({ theme: "dark", mapView: "flat" });
  expect(screen.getByRole("radio", { name: "위에서" })).toBeChecked();
});
