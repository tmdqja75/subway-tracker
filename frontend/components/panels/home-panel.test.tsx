import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { startJourney } from "../../lib/api";
import { savedRoute } from "../../test/fixtures";
import { HomePanel, homeScene } from "./home-panel";

vi.mock("../../lib/api", async (original) => ({
  ...await original<typeof import("../../lib/api")>(),
  startJourney: vi.fn(),
}));

const home = { ...savedRoute, id: 8, name: "퇴근" };
const calls = { onRetry: vi.fn(), onStarted: vi.fn(), onSearch: vi.fn() };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const tap = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(startJourney).mockResolvedValue({ journey_id: 1, state: "awaiting_board" });
});

describe("HomePanel", () => {
  it("lists each route with its ends and lines", () => {
    render(<HomePanel failed={false} routes={[savedRoute, home]} {...calls} />);
    expect(button(/^출근/)).toHaveTextContent("출근상계에서 선릉");
    expect(screen.getAllByRole("img", { name: "4호선, 2호선, 수인분당선" })).toHaveLength(2);
  });

  it("starts a route once, even when tapped twice", async () => {
    render(<HomePanel failed={false} routes={[savedRoute, home]} {...calls} />);
    act(() => { fireEvent.click(button(/^출근/)); fireEvent.click(button(/^출근/)); });
    await tap(/^퇴근/);
    expect(vi.mocked(startJourney).mock.calls.map((call) => call[0])).toEqual([{ itinerary: savedRoute.itinerary }]);
    expect(calls.onStarted).toHaveBeenCalledTimes(1);
  });

  it("says when a ride couldn't start, and lets the rider try again", async () => {
    vi.mocked(startJourney).mockRejectedValueOnce(new Error("offline"));
    render(<HomePanel failed={false} routes={[savedRoute]} {...calls} />);
    await tap(/^출근/);
    expect(screen.getByRole("alert")).toHaveTextContent("여정을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
    await tap(/^출근/);
    expect(calls.onStarted).toHaveBeenCalledTimes(1);
  });

  it("invites the owner to save a route when there is none", async () => {
    render(<HomePanel failed={false} routes={[]} {...calls} />);
    expect(screen.getByText("자주 타는 경로를 저장해 두면 한 번에 시작할 수 있어요.")).toBeInTheDocument();
    await tap("다른 역으로 가기");
    expect(calls.onSearch).toHaveBeenCalledTimes(1);
  });

  it("can search and retry when the routes don't load", async () => {
    render(<HomePanel failed routes={null} {...calls} />);
    expect(screen.getByText("저장한 경로를 불러오지 못했어요.")).toBeInTheDocument();
    await tap("다시 시도");
    expect(calls.onRetry).toHaveBeenCalledTimes(1);
    await tap("다른 역으로 가기");
    expect(calls.onSearch).toHaveBeenCalledTimes(1);
  });

  it("claims nothing while the routes load", () => {
    render(<HomePanel failed={false} routes={null} {...calls} />);
    expect(screen.queryByText(/저장/)).toBeNull();
    expect(button("다른 역으로 가기")).toBeEnabled();
  });
});

describe("homeScene", () => {
  it("draws the first route in its line colors and names only its ends", () => {
    const scene = homeScene([savedRoute, home]);
    expect(scene.lines.map((line) => line.color)).toEqual(["#00A4E3", "#00A84D", "#F5A200"]);
    expect(scene.lines[0].path).toEqual(savedRoute.itinerary.legs[0].shape);
    expect(scene.stops.map((stop) => [stop.name, stop.size, stop.label])).toEqual([
      ["상계", "large", true], ["동대문역사문화공원", "small", false], ["왕십리", "small", false], ["선릉", "large", true],
    ]);
    expect(scene.trains).toEqual([]);
    expect(scene.camera).toEqual({ mode: "fit", points: savedRoute.itinerary.legs.flatMap((leg) => leg.shape) });
    expect(homeScene([home]).key).not.toBe(scene.key);
  });

  it("shows the city without saved routes", () => {
    expect(homeScene([])).toMatchObject({ lines: [], stops: [], trains: [], camera: { mode: "city" } });
  });
});
