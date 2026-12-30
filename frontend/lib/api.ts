import type {
  AlarmSettings,
  BoardJourneyRequest,
  CurrentArrivalsResponse,
  CurrentJourneyResponse,
  Itinerary,
  JourneyStartedResponse,
  OkResponse,
  RouteHistoryResponse,
  RouteSearchRequest,
  SavedRoute,
  StartJourneyRequest,
  Station,
  TrackPoint,
  WebPushConfigResponse,
  WebPushSubscriptionRequest,
  WebPushSubscriptionStatusResponse,
} from "./types";

function networkErrorMessage(): string {
  const server = typeof location === "undefined" ? "서버" : `서버(${location.origin})`;
  return `${server}에 연결할 수 없어요. uvicorn이 실행 중인지, 주소/포트가 맞는지 확인하세요.`;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface RequestOptions {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
}

function isDetailResponse(value: unknown): value is { detail: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "detail" in value &&
    typeof value.detail === "string"
  );
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError"
  );
}

/** Performs a same-origin JSON request using the backend's canonical /api paths. */
export async function requestJson<T>(path: string, options: RequestOptions): Promise<T> {
  let response: Response;

  try {
    response = await fetch(path, {
      method: options.method,
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal: options.signal,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
  } catch (error: unknown) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? error;
    }
    if (isAbortError(error)) {
      throw error;
    }
    throw new ApiError(networkErrorMessage());
  }

  if (!response.ok) {
    let errorBody: unknown;
    try {
      errorBody = await response.json();
    } catch (error: unknown) {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? error;
      }
      if (isAbortError(error)) {
        throw error;
      }
      errorBody = undefined;
    }
    throw new ApiError(
      isDetailResponse(errorBody) ? errorBody.detail : `HTTP ${response.status}`,
      response.status,
    );
  }

  return response.json() as Promise<T>;
}

export function searchStations(query: string, signal?: AbortSignal): Promise<Station[]> {
  return requestJson<Station[]>(`/api/stations/search?q=${encodeURIComponent(query)}`, {
    method: "GET",
    signal,
  });
}

export function searchRoutes(
  request: RouteSearchRequest,
  signal?: AbortSignal,
): Promise<Itinerary[]> {
  return requestJson<Itinerary[]>("/api/routes", { method: "POST", body: request, signal });
}

export function getRouteHistory(signal?: AbortSignal): Promise<RouteHistoryResponse> {
  return requestJson<RouteHistoryResponse>("/api/routes/history", { method: "GET", signal });
}

export function getSavedRoutes(signal?: AbortSignal): Promise<SavedRoute[]> {
  return requestJson<SavedRoute[]>("/api/saved-routes", { method: "GET", signal });
}

export function addSavedRoute(
  name: string,
  itinerary: Itinerary,
  signal?: AbortSignal,
): Promise<SavedRoute> {
  return requestJson<SavedRoute>("/api/saved-routes", {
    method: "POST",
    body: { name, itinerary },
    signal,
  });
}

export function renameSavedRoute(id: number, name: string, signal?: AbortSignal): Promise<SavedRoute> {
  return requestJson<SavedRoute>(`/api/saved-routes/${id}`, { method: "PATCH", body: { name }, signal });
}

export function orderSavedRoutes(ids: number[], signal?: AbortSignal): Promise<SavedRoute[]> {
  return requestJson<SavedRoute[]>("/api/saved-routes/order", { method: "PUT", body: { ids }, signal });
}

export function deleteSavedRoute(id: number, signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>(`/api/saved-routes/${id}`, { method: "DELETE", signal });
}

export function getAlarmSettings(signal?: AbortSignal): Promise<AlarmSettings> {
  return requestJson<AlarmSettings>("/api/settings/alarm", { method: "GET", signal });
}

export function putAlarmSettings(settings: AlarmSettings, signal?: AbortSignal): Promise<AlarmSettings> {
  return requestJson<AlarmSettings>("/api/settings/alarm", { method: "PUT", body: settings, signal });
}

export function getNotificationConfig(signal?: AbortSignal): Promise<WebPushConfigResponse> {
  return requestJson<WebPushConfigResponse>("/api/notifications/config", { method: "GET", signal });
}

export function getNotificationSubscriptionStatus(
  signal?: AbortSignal,
): Promise<WebPushSubscriptionStatusResponse> {
  return requestJson<WebPushSubscriptionStatusResponse>("/api/notifications/subscription", {
    method: "GET",
    signal,
  });
}

export function registerNotificationSubscription(
  subscription: WebPushSubscriptionRequest,
  signal?: AbortSignal,
): Promise<WebPushSubscriptionStatusResponse> {
  return requestJson<WebPushSubscriptionStatusResponse>("/api/notifications/subscription", {
    method: "POST",
    body: subscription,
    signal,
  });
}

export function unsubscribeNotification(endpoint: string, signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/notifications/subscription", {
    method: "DELETE",
    body: { endpoint },
    signal,
  });
}

export function startJourney(
  request: StartJourneyRequest,
  signal?: AbortSignal,
): Promise<JourneyStartedResponse> {
  return requestJson<JourneyStartedResponse>("/api/journeys", {
    method: "POST",
    body: request,
    signal,
  });
}

const SOCKET_DELAY_MS = 1_500;

/**
 * After the app was in the background its HTTP/2 connection is often dead, and
 * WebKit keeps requests on it for about 13 s. A WebSocket always gets a new
 * connection, so a slow request is also asked that way. The request itself runs
 * on: waiting is what makes WebKit replace the dead connection for later ones.
 */
export function getCurrentJourney(signal?: AbortSignal): Promise<CurrentJourneyResponse> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket | undefined;
    const timer = setTimeout(() => {
      socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/journeys/current/socket`);
      socket.onmessage = ({ data }: MessageEvent<string>) => {
        stop();
        resolve(JSON.parse(data));
      };
    }, SOCKET_DELAY_MS);
    const stop = () => {
      clearTimeout(timer);
      socket?.close();
      signal?.removeEventListener("abort", stop);
    };
    signal?.addEventListener("abort", stop);
    requestJson<CurrentJourneyResponse>("/api/journeys/current", { method: "GET", signal })
      .finally(stop)
      .then(resolve, reject);
  });
}

export function getCurrentArrivals(signal?: AbortSignal): Promise<CurrentArrivalsResponse> {
  return requestJson<CurrentArrivalsResponse>("/api/journeys/current/arrivals", {
    method: "GET",
    signal,
  });
}

export function boardCurrentJourney(
  trainNo: BoardJourneyRequest["train_no"],
  retroactive: BoardJourneyRequest["retroactive"],
  signal?: AbortSignal,
): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/board", {
    method: "POST",
    body: { train_no: trainNo, retroactive },
    signal,
  });
}

export function alightCurrentJourney(signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/alight", { method: "POST", signal });
}

export function markCurrentJourneyMissed(signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/missed", { method: "POST", signal });
}

export function cancelCurrentJourney(signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/cancel", { method: "POST", signal });
}

export function stopAndSendCurrentJourney(signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/stop", { method: "POST", signal });
}

export function retryCurrentJourneyPush(signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/retry-push", {
    method: "POST",
    signal,
  });
}

export function commitCurrentJourneyTimeline(signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/commit-timeline", {
    method: "POST",
    signal,
  });
}

export function dismissCurrentJourney(signal?: AbortSignal): Promise<OkResponse> {
  return requestJson<OkResponse>("/api/journeys/current/dismiss", { method: "POST", signal });
}

export function getCurrentJourneyPoints(signal?: AbortSignal): Promise<TrackPoint[]> {
  return requestJson<TrackPoint[]>("/api/journeys/current/points", { method: "GET", signal });
}
