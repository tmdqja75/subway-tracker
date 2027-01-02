import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MapScene } from "../../lib/map-scene";
import { MapStage } from "./map-stage";

const mock = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./engine", () => ({ createMapEngine: mock.create }));

const engine = {
  setScene: vi.fn(), setTheme: vi.fn(), setMapView: vi.fn(), setInset: vi.fn(), recenter: vi.fn(), destroy: vi.fn(),
};
const scene = (key: string): MapScene => ({ key, lines: [], stops: [], trains: [], camera: { mode: "city" } });
const inset = { left: 0, bottom: 200 };

function stage(props: Partial<React.ComponentProps<typeof MapStage>> = {}) {
  return <MapStage inset={inset} mapView="tilted" onTrainTap={() => {}} scene={scene("a")} theme="light" {...props} />;
}

const options = () => mock.create.mock.calls[0][1];

beforeEach(() => {
  vi.clearAllMocks();
  mock.create.mockReturnValue(engine);
});

describe("MapStage", () => {
  it("keeps one engine and passes it every change", async () => {
    const view = render(stage());
    await waitFor(() => expect(engine.setScene).toHaveBeenLastCalledWith(scene("a")));
    expect(options()).toMatchObject({ theme: "light", mapView: "tilted", reducedMotion: false });
    expect(engine.setInset).toHaveBeenLastCalledWith(inset);

    view.rerender(stage({ scene: scene("b") }));
    view.rerender(stage({ scene: scene("c"), theme: "dark", mapView: "flat", inset: { left: 380, bottom: 0 } }));

    expect(engine.setScene).toHaveBeenLastCalledWith(scene("c"));
    expect(engine.setTheme).toHaveBeenLastCalledWith("dark");
    expect(engine.setMapView).toHaveBeenLastCalledWith("flat");
    expect(engine.setInset).toHaveBeenLastCalledWith({ left: 380, bottom: 0 });
    expect(mock.create).toHaveBeenCalledTimes(1);
  });

  it("starts with the newest values when they changed while the map was loading", async () => {
    const view = render(stage());
    view.rerender(stage({ scene: scene("late"), theme: "dark" }));
    await waitFor(() => expect(engine.setScene).toHaveBeenLastCalledWith(scene("late")));
    expect(options()).toMatchObject({ theme: "dark" });
  });

  it("calls the newest tap handler", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const view = render(stage({ onTrainTap: first }));
    await waitFor(() => expect(mock.create).toHaveBeenCalled());
    view.rerender(stage({ onTrainTap: second }));
    options().onTrainTap("4579");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("4579");
  });

  it("destroys the engine when it goes away, even while still loading", async () => {
    const view = render(stage());
    await waitFor(() => expect(mock.create).toHaveBeenCalled());
    view.unmount();
    expect(engine.destroy).toHaveBeenCalledTimes(1);

    mock.create.mockClear();
    render(stage()).unmount();
    await act(async () => {});
    expect(mock.create).not.toHaveBeenCalled();
  });

  it("offers a way back only after following stops", async () => {
    const follow: MapScene = { ...scene("ride"), camera: { mode: "follow", trainId: "1" } };
    const view = render(stage({ scene: follow }));
    await waitFor(() => expect(mock.create).toHaveBeenCalled());
    const button = () => screen.queryByRole("button", { name: "내 열차로 돌아가기" });
    expect(button()).toBeNull();

    act(() => options().onFollowChange(false));
    fireEvent.click(button()!);
    expect(engine.recenter).toHaveBeenCalledTimes(1);

    act(() => options().onFollowChange(true));
    expect(button()).toBeNull();

    // a train on its way can be found again too
    act(() => options().onFollowChange(false));
    view.rerender(stage({ scene: { ...scene("ride"), camera: { mode: "fit", points: [], step: 2 } } }));
    expect(button()).not.toBeNull();

    // nothing to go back to when the map shows a whole route
    act(() => options().onFollowChange(false));
    view.rerender(stage());
    expect(button()).toBeNull();
  });

  it.each([
    ["the map reports a failure", () => act(() => options().onFail())],
    ["the map cannot start", () => {}],
  ])("leaves a quiet plain area when %s", async (name, fail) => {
    if (name === "the map cannot start") {
      mock.create.mockImplementation(() => {
        throw new Error("no WebGL");
      });
    }
    const { container } = render(stage());
    await waitFor(() => expect(mock.create).toHaveBeenCalled());
    fail();
    await waitFor(() => expect(container.querySelector("[data-failed]")).not.toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
