import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  addSavedRoute,
  alightCurrentJourney,
  boardCurrentJourney,
  cancelCurrentJourney,
  deleteSavedRoute,
  dismissCurrentJourney,
  getAlarmSettings,
  getCurrentArrivals,
  getCurrentJourney,
  getCurrentJourneyPoints,
  getNotificationConfig,
  getNotificationSubscriptionStatus,
  getRouteHistory,
  getSavedRoutes,
  markCurrentJourneyMissed,
  orderSavedRoutes,
  putAlarmSettings,
  registerNotificationSubscription,
  renameSavedRoute,
  retryCurrentJourneyPush,
  searchRoutes,
  searchStations,
  startJourney,
  stopAndSendCurrentJourney,
  unsubscribeNotification,
} from "./api";
import type {
  ApiErrorResponse,
  BoardJourneyRequest,
  JourneyStartedResponse,
  RouteHistoryResponse,
  RouteSearchRequest,
  StartJourneyRequest,
  WebPushSubscriptionRequest,
} from "./types";
import { itinerary, station } from "../test/fixtures";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rider API client", () => {
  it("returns typed success JSON and encodes station-search queries", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([station]));
    vi.stubGlobal("fetch", fetchMock);

    await expect(searchStations("강남 역&2호선")).resolves.toEqual([station]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/stations/search?q=%EA%B0%95%EB%82%A8%20%EC%97%AD%262%ED%98%B8%EC%84%A0",
      expect.objectContaining({ cache: "no-store", method: "GET" }),
    );
  });

  it("sends JSON bodies and content type for write endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([itinerary]))
      .mockResolvedValueOnce(jsonResponse([itinerary]));
    vi.stubGlobal("fetch", fetchMock);
    const nullableStationIds: RouteSearchRequest = {
      start: "강남",
      end: "역삼",
      start_id: null,
      end_id: null,
    };
    const omittedStationIds: RouteSearchRequest = { start: "강남", end: "역삼" };

    await expect(searchRoutes(nullableStationIds)).resolves.toEqual([itinerary]);
    await expect(searchRoutes(omittedStationIds)).resolves.toEqual([itinerary]);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/routes",
      expect.objectContaining({
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          start: "강남",
          end: "역삼",
          start_id: null,
          end_id: null,
        }),
      }),
    );
  });

  it("extracts backend detail text into ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ detail: "station not found: 없는역" }, 404)),
    );

    await expect(searchRoutes({ start: "없는역", end: "강남" })).rejects.toMatchObject({
      name: "ApiError",
      status: 404,
      message: "station not found: 없는역",
    });
  });

  it("uses the Korean network error message when fetch cannot connect", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Load failed")));

    await expect(getCurrentJourney()).rejects.toEqual(
      expect.objectContaining({
        name: "ApiError",
        message:
          `서버(${window.location.origin})에 연결할 수 없어요. ` +
          "uvicorn이 실행 중인지, 주소/포트가 맞는지 확인하세요.",
      }),
    );
  });

  it("preserves AbortError rejections instead of converting them to ApiError", async () => {
    const abortError = new DOMException("The request was aborted", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));

    await expect(getCurrentJourney()).rejects.toBe(abortError);
  });

  it("preserves an AbortSignal reason when the request is cancelled", async () => {
    const controller = new AbortController();
    const reason = new Error("poll superseded");
    controller.abort(reason);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Load failed")));

    await expect(getCurrentJourney(controller.signal)).rejects.toBe(reason);
  });

  it("preserves cancellation when a non-OK response body rejects during parsing", async () => {
    const controller = new AbortController();
    const abortError = new DOMException("The request was aborted", "AbortError");
    controller.abort(abortError);
    const response = {
      ok: false,
      status: 503,
      json: vi.fn().mockRejectedValue(abortError),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    await expect(getCurrentJourney(controller.signal)).rejects.toBe(abortError);
    expect(response.json).toHaveBeenCalledOnce();
  });

  it("rethrows AbortError when a non-OK response body parsing is cancelled", async () => {
    const abortError = new DOMException("The request was aborted", "AbortError");
    const response = {
      ok: false,
      status: 503,
      json: vi.fn().mockRejectedValue(abortError),
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    await expect(getCurrentJourney()).rejects.toBe(abortError);
    expect(response.json).toHaveBeenCalledOnce();
  });

  it("forwards AbortSignal while keeping reads uncached", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ state: "idle" }));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    await expect(getCurrentJourney(controller.signal)).resolves.toEqual({ state: "idle" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/journeys/current",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      }),
    );
  });

  it("gets typed route history with the canonical read request init", async () => {
    const history = {
      most_used: [{ start: station, end: { ...station, station_id: "0223", name: "역삼" } }],
      recent: [],
    } satisfies RouteHistoryResponse;
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(history));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();

    await expect(getRouteHistory(controller.signal)).resolves.toEqual(history);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/routes/history",
      {
        method: "GET",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        signal: controller.signal,
      },
    );
  });

  it("uses the complete no-store and AbortSignal contract for Web Push endpoints", async () => {
    const controller = new AbortController();
    const subscription = {
      endpoint: "https://push.example/subscription",
      keys: { p256dh: "public-key", auth: "auth-secret" },
    } satisfies WebPushSubscriptionRequest;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ enabled: true, public_key: "BElongVapidKey" }))
      .mockResolvedValueOnce(jsonResponse({ enabled: false }))
      .mockResolvedValueOnce(jsonResponse({ enabled: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getNotificationConfig(controller.signal)).resolves.toEqual({
      enabled: true,
      public_key: "BElongVapidKey",
    });
    await expect(getNotificationSubscriptionStatus(controller.signal)).resolves.toEqual({ enabled: false });
    await expect(registerNotificationSubscription(subscription, controller.signal)).resolves.toEqual({ enabled: true });
    await expect(unsubscribeNotification(subscription.endpoint, controller.signal)).resolves.toEqual({ ok: true });

    expect(fetchMock.mock.calls).toEqual([
      [
        "/api/notifications/config",
        { method: "GET", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: controller.signal },
      ],
      [
        "/api/notifications/subscription",
        { method: "GET", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: controller.signal },
      ],
      [
        "/api/notifications/subscription",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          signal: controller.signal,
          body: JSON.stringify(subscription),
        },
      ],
      [
        "/api/notifications/subscription",
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          signal: controller.signal,
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        },
      ],
    ]);
  });

  it("calls every rider endpoint with its complete RequestInit contract", async () => {
    const startedResponse = {
      journey_id: 1,
      state: "awaiting_board",
    } satisfies JourneyStartedResponse;
    const routeRequest: RouteSearchRequest = {
      start: "강남",
      end: "역삼",
      start_id: null,
      end_id: null,
    };
    const startRequest: StartJourneyRequest = { itinerary };
    const timerBoardRequest: BoardJourneyRequest = { train_no: null, retroactive: false };
    const fetchMock = vi
      .fn()
      .mockImplementation((path: string) => jsonResponse(path === "/api/journeys" ? startedResponse : { ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const cases: Array<{
      path: string;
      call: () => Promise<unknown>;
      method: "GET" | "POST";
      body?: unknown;
    }> = [
      {
        path: "/api/stations/search?q=%EA%B0%95%EB%82%A8%20%EC%97%AD%262%ED%98%B8%EC%84%A0",
        call: () => searchStations("강남 역&2호선"),
        method: "GET",
      },
      { path: "/api/routes", call: () => searchRoutes(routeRequest), method: "POST", body: routeRequest },
      { path: "/api/routes/history", call: () => getRouteHistory(), method: "GET" },
      { path: "/api/journeys", call: () => startJourney(startRequest), method: "POST", body: startRequest },
      { path: "/api/journeys/current", call: () => getCurrentJourney(), method: "GET" },
      { path: "/api/journeys/current/arrivals", call: () => getCurrentArrivals(), method: "GET" },
      {
        path: "/api/journeys/current/board",
        call: () => boardCurrentJourney(null, false),
        method: "POST",
        body: { train_no: null, retroactive: false },
      },
      { path: "/api/journeys/current/alight", call: () => alightCurrentJourney(), method: "POST" },
      { path: "/api/journeys/current/missed", call: () => markCurrentJourneyMissed(), method: "POST" },
      { path: "/api/journeys/current/cancel", call: () => cancelCurrentJourney(), method: "POST" },
      { path: "/api/journeys/current/stop", call: () => stopAndSendCurrentJourney(), method: "POST" },
      {
        path: "/api/journeys/current/retry-push",
        call: () => retryCurrentJourneyPush(),
        method: "POST",
      },
      { path: "/api/journeys/current/points", call: () => getCurrentJourneyPoints(), method: "GET" },
    ];

    for (const endpoint of cases) {
      await endpoint.call();
    }

    expect(fetchMock.mock.calls).toHaveLength(cases.length);
    cases.forEach((endpoint, index) => {
      const expectedInit = {
        method: endpoint.method,
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        signal: undefined,
        ...(endpoint.body === undefined ? {} : { body: JSON.stringify(endpoint.body) }),
      };
      expect(fetchMock.mock.calls[index]).toEqual([endpoint.path, expectedInit]);
    });
    expect(timerBoardRequest).toEqual({ train_no: null, retroactive: false });
  });

  it("sends the retroactive choice and forwards cancellation for boarding", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(boardCurrentJourney("2221", true, controller.signal)).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/journeys/current/board",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ train_no: "2221", retroactive: true }),
        signal: controller.signal,
      }),
    );
  });

  it("models both text and FastAPI validation-list error details", () => {
    const textError: ApiErrorResponse = { detail: "station not found" };
    const validationError: ApiErrorResponse = {
      detail: [
        {
          type: "missing",
          loc: ["body", "start"],
          msg: "Field required",
          input: {},
        },
      ],
    };

    expect(textError.detail).toBe("station not found");
    expect(validationError.detail).toHaveLength(1);
  });

  it("exports ApiError as the safe client error type", () => {
    expect(new ApiError("failure", 500)).toBeInstanceOf(Error);
  });

  it.each<[string, () => Promise<unknown>, string, string, unknown]>([
    ["lists saved routes", () => getSavedRoutes(), "GET", "/api/saved-routes", undefined],
    ["adds one", () => addSavedRoute("출근", itinerary), "POST", "/api/saved-routes", { name: "출근", itinerary }],
    ["renames one", () => renameSavedRoute(3, "회사"), "PATCH", "/api/saved-routes/3", { name: "회사" }],
    ["orders them", () => orderSavedRoutes([2, 1]), "PUT", "/api/saved-routes/order", { ids: [2, 1] }],
    ["deletes one", () => deleteSavedRoute(3), "DELETE", "/api/saved-routes/3", undefined],
    ["reads the alarm", () => getAlarmSettings(), "GET", "/api/settings/alarm", undefined],
    [
      "saves the alarm",
      () => putAlarmSettings({ stops_before: 2, include_transfers: false }),
      "PUT",
      "/api/settings/alarm",
      { stops_before: 2, include_transfers: false },
    ],
    ["dismisses a finished ride", () => dismissCurrentJourney(), "POST", "/api/journeys/current/dismiss", undefined],
  ])("%s", async (_name, call, method, path, body) => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await call();

    const [url, init] = fetchMock.mock.calls[0];
    expect([url, init.method]).toEqual([path, method]);
    expect(init.body === undefined ? undefined : JSON.parse(init.body)).toEqual(body);
  });
});

describe("getCurrentJourney on a dead connection", () => {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    onmessage: ((event: { data: string }) => void) | null = null;
    close = vi.fn();
    constructor(public url: string) { sockets.push(this); }
  }
  const setUp = (fetchMock: typeof fetch) => {
    vi.useFakeTimers();
    sockets.length = 0;
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", fetchMock);
  };
  afterEach(() => { vi.useRealTimers(); });

  it("takes the answer from a socket when the request hangs, and lets the request run on", async () => {
    let signal: AbortSignal | undefined;
    setUp((_url, init) => { signal = init!.signal!; return new Promise(() => {}); });
    const answer = getCurrentJourney(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets.map(({ url }) => url)).toEqual([
      `${window.location.origin.replace("http", "ws")}/api/journeys/current/socket`,
    ]);
    sockets[0].onmessage!({ data: '{"state":"idle"}' });
    await expect(answer).resolves.toEqual({ state: "idle" });
    expect(sockets[0].close).toHaveBeenCalled();
    expect(signal!.aborted).toBe(false);
  });

  it("opens no socket after a quick answer or a cancelled request", async () => {
    setUp(async () => new Response('{"state":"idle"}'));
    await expect(getCurrentJourney()).resolves.toEqual({ state: "idle" });
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const controller = new AbortController();
    void getCurrentJourney(controller.signal);
    controller.abort();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sockets).toHaveLength(0);
  });
});
