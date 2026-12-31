import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useHashView } from "./use-hash-view";

beforeEach(() => history.replaceState(null, "", "/"));

describe("useHashView", () => {
  it("opens a view in the address and closes it with the back button", async () => {
    const { result } = renderHook(() => useHashView());
    act(() => result.current.open("settings"));
    expect(location.hash).toBe("#settings");
    expect(result.current.view).toBe("settings");

    act(() => history.back());
    await waitFor(() => expect(result.current.view).toBeNull());
    expect(location.hash).toBe("");
  });

  it("closes from the app the same way as the back button", async () => {
    const { result } = renderHook(() => useHashView());
    act(() => result.current.open("search"));
    act(() => result.current.close());
    await waitFor(() => expect(result.current.view).toBeNull());
    expect(location.hash).toBe("");
  });

  it("starts closed when the page is loaded with a view in the address", () => {
    history.replaceState(null, "", "/#settings");
    const { result } = renderHook(() => useHashView());
    expect(result.current.view).toBeNull();
    expect(location.hash).toBe("");
  });

  it("ignores an address it does not know", () => {
    const { result } = renderHook(() => useHashView());
    act(() => {
      history.pushState(null, "", "/#nope");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(result.current.view).toBeNull();
  });
});
