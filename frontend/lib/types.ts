/** Backend API payload contracts. Coordinates are always [latitude, longitude]. */

export type Coordinate = [lat: number, lon: number];

export interface Station {
  station_id: string;
  name: string;
  line: string;
  lat: number;
  lon: number;
}

export interface RouteHistoryItem {
  start: Station;
  end: Station;
}

export interface RouteHistoryResponse {
  most_used: RouteHistoryItem[];
  recent: RouteHistoryItem[];
}

export interface LegStation {
  index: number;
  name: string;
  lat: number;
  lon: number;
}

export interface SubwayLeg {
  route: string;
  line_key: string | null;
  mode: string;
  section_time: number;
  start_name: string;
  end_name: string;
  stations: LegStation[];
  shape: Coordinate[];
  transfer_walk_shape: Coordinate[];
  transfer_walk_time: number;
}

export interface Itinerary {
  total_time: number;
  transfer_count: number;
  total_walk_time: number;
  fare: number | null;
  legs: SubwayLeg[];
  summary: string[];
  /** True when this itinerary was built from an opposite-direction cache hit. */
  is_reversed: boolean;
}

export interface SavedRoute {
  id: number;
  name: string;
  itinerary: Itinerary;
}

export interface AlarmSettings {
  stops_before: 1 | 2 | 3;
  include_transfers: boolean;
}

export interface ArrivingTrain {
  train_no: string;
  line_name: string;
  terminus: string;
  direction_label: string;
  eta_seconds: number;
  arrival_msg: string;
  /** Station-relative provider state, used to render arrived trains on the station node. */
  status: "approaching" | "arrived" | "departed";
  stations_away: number | null;
  stations_away_estimated: boolean;
  matches_direction: boolean;
  is_express: boolean;
}

export type OnboardTrainStatus = "approaching" | "arrived" | "departed" | "between";

export interface OnboardTrain {
  train_no: string;
  line_name: string;
  terminus: string;
  direction_label: string;
  station_name: string;
  station_index: number;
  status: OnboardTrainStatus;
  observed_at: number;
  matches_direction: boolean;
  is_express: boolean;
}

export interface TrackPoint {
  lat: number;
  lon: number;
  ts: number;
  estimated: boolean;
}

export interface TrainStatus {
  train_no: string;
  station_name: string;
  station_index: number | null; // Next station while status is "between".
  status: string;
  lat: number;
  lon: number;
  updated_at: number;
}

/** Where the boarded train is until it leaves the boarding stop. */
export interface TrainApproach {
  stops_away: number;
  status: ArrivingTrain["status"];
  /** Stops before boarding, farthest to nearest, reaching past the train. */
  before: EarlierStop[];
}

export type JourneyState =
  | "awaiting_board"
  | "on_train"
  | "pushing"
  | "completed"
  | "push_failed"
  | "cancelled";

export type ActiveJourneyState = Exclude<JourneyState, "cancelled">;
export type TrackingMode = "realtime" | "timer";

export interface JourneyLegSnapshot {
  route: string;
  line_key: string | null;
  start: string;
  end: string;
  covered: boolean;
  /** Its trains come from a timetable, not from live positions. */
  timetable: boolean;
  section_time: number;
  stations: LegStation[];
  shape: Coordinate[];
  transfer_walk_shape: Coordinate[];
  transfer_walk_time: number;
}

export interface JourneyTripLeg {
  route: string;
  line_key: string | null;
  section_time: number;
  start: string;
  end: string;
  stations: LegStation[];
  shape: Coordinate[];
  transfer_walk_shape: Coordinate[];
}

export interface JourneyTrip {
  legs: JourneyTripLeg[];
}

export interface TransferProgress {
  sent_points: number;
  total_points: number;
  remaining_points: number;
  progress_percent: number;
}

export interface PushFailureTransfer extends TransferProgress {
  reason: string;
  message: string;
  detail: string;
  can_retry: true;
}

export type JourneyTransfer = TransferProgress | PushFailureTransfer;

interface ActiveJourneySnapshotBase {
  journey_id: number;
  leg_idx: number;
  leg_count: number;
  leg: JourneyLegSnapshot;
  summary: string[];
  train: TrainStatus | null;
  approach: TrainApproach | null;
  tracking_mode: TrackingMode | null;
  history_estimated: boolean;
  /** The rider stopped before the planned end. */
  ended_early: boolean;
  /** This ride was merged into the Reitti timeline since the server started. */
  merged: boolean;
  point_count: number;
  error: string | null;
  trip: JourneyTrip;
}

export type ActiveJourneySnapshot =
  | (ActiveJourneySnapshotBase & { state: "awaiting_board"; transfer: null })
  | (ActiveJourneySnapshotBase & { state: "on_train"; transfer: null })
  | (ActiveJourneySnapshotBase & { state: "pushing"; transfer: TransferProgress })
  | (ActiveJourneySnapshotBase & { state: "completed"; transfer: TransferProgress })
  | (ActiveJourneySnapshotBase & { state: "push_failed"; transfer: PushFailureTransfer });

export type OnTrainJourney = Extract<ActiveJourneySnapshot, { state: "on_train" }>;

export interface IdleJourneySnapshot {
  state: "idle";
}

export type CurrentJourneyResponse = ActiveJourneySnapshot | IdleJourneySnapshot;

export interface ViaStop {
  name: string;
  station_id?: string | null;
}

export interface RouteSearchRequest {
  start: string;
  end: string;
  start_id?: string | null;
  end_id?: string | null;
  vias?: ViaStop[];
}

export interface StartJourneyRequest {
  itinerary: Itinerary;
}

export interface BoardJourneyRequest {
  train_no: string | null;
  retroactive: boolean;
}

export interface JourneyStartedResponse {
  journey_id: number;
  state: JourneyState;
}

export interface EarlierStop {
  name: string;
  lat: number | null;
  lon: number | null;
  /** Tmap's track to the next stop, empty when no saved route passes there. */
  track?: Coordinate[];
}

export interface CurrentArrivalsResponse {
  covered: boolean;
  trains: ArrivingTrain[];
  already_onboard: OnboardTrain[];
  /** Stops before boarding, farthest to nearest, reaching past the farthest approaching train. */
  before: EarlierStop[];
}

export interface WebPushSubscriptionKeysRequest {
  p256dh: string;
  auth: string;
}

export interface WebPushSubscriptionRequest {
  endpoint: string;
  keys: WebPushSubscriptionKeysRequest;
}

export interface WebPushConfigResponse {
  enabled: boolean;
  public_key: string | null;
}

export interface WebPushSubscriptionStatusResponse {
  enabled: boolean;
}

export interface OkResponse {
  ok: true;
}

export interface FastApiValidationError {
  type: string;
  loc: Array<string | number>;
  msg: string;
  input: unknown;
  ctx?: Record<string, unknown>;
}

export interface ApiErrorResponse {
  detail: string | FastApiValidationError[];
}
