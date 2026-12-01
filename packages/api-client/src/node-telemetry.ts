/** Administrative telemetry deliberately omits node/user connection credentials. */
export type TelemetryFreshness =
  "missing" | "unknown" | "fresh" | "stale" | "invalid";
export interface TelemetryTimestamp {
  state: TelemetryFreshness;
  updated_at: number | null;
  expires_at: number | null;
}
export interface TelemetryNode {
  id: number;
  name: string;
  type: string;
  host: string;
  port: number;
  enabled: boolean;
  machine_id: number | null;
  last_seen_at: number | null;
  online: boolean;
  heartbeat_state: "never" | "online" | "stale" | "disabled" | "invalid";
}
export interface TelemetryNodeList {
  items: TelemetryNode[];
  page: number;
  has_more: boolean;
  server_time: number;
  freshness_seconds: number;
}
export interface TelemetryResource {
  total: number;
  used: number;
  percent: number | null;
}
export interface TelemetryStatus {
  cpu: number | null;
  mem: TelemetryResource | null;
  swap: TelemetryResource | null;
  disk: TelemetryResource | null;
  kernel_status: boolean | null;
}
export interface TelemetryMetrics {
  uptime: number | null;
  goroutines: number | null;
  active_connections: number | null;
  total_connections: number | null;
  total_users: number | null;
  active_users: number | null;
  inbound_speed: number | null;
  outbound_speed: number | null;
  cpu_per_core: number[];
  load: [number | null, number | null, number | null];
  kernel_status: boolean | null;
}
export interface NodeTelemetry {
  node: TelemetryNode;
  server_time: number;
  freshness_seconds: number;
  status: TelemetryTimestamp & { data: TelemetryStatus | null };
  metrics: TelemetryTimestamp & { data: TelemetryMetrics | null };
  connections: {
    users: number;
    connections: string;
    capped: boolean;
    sampled_limit: number;
    expires_at: number;
  };
  warnings: string[];
}
export interface NodeOnlineConnections {
  node_id: number;
  server_time: number;
  freshness_seconds: number;
  page: number;
  has_more: boolean;
  items: {
    user_id: number;
    email: string;
    connections: number;
    seen_at: number;
    expires_at: number;
  }[];
}
