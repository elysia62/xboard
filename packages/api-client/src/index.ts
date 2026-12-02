export type * from "./node-telemetry";
export type { TelegramConfig, TelegramUserConfig } from "@xboard/contracts";
export type {
  UserNodeStatus,
  KnowledgeCatalog,
  PublishedKnowledgeArticle,
} from "@xboard/contracts";
import type {
  User,
  Plan,
  Notice,
  SubscriptionNode,
  protocolSettings,
} from "@xboard/contracts";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface ErrorEnvelope {
  error?: { message?: string; code?: string; request_id?: string };
}
export interface RequestOptions extends RequestInit {
  /** Long administrative jobs opt in without disabling caller cancellation. */
  timeoutMs?: number;
}
export async function request<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { timeoutMs = 20_000, signal: callerSignal, ...init } = options;
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, deadline])
    : deadline;
  const headers = new Headers(init.headers);
  if (!headers.has("Accept")) headers.set("Accept", "application/json");
  let response: Response;
  let result: { data: T } & ErrorEnvelope;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "include",
      headers,
      signal,
    });
    try {
      result = (await response.json()) as typeof result;
      if (
        !result ||
        typeof result !== "object" ||
        (response.ok && !("data" in result))
      )
        throw new Error("invalid_envelope");
    } catch (error) {
      if (signal.aborted) throw error;
      throw new ApiError(
        "服务返回了无法读取的响应。",
        response.status,
        "invalid_response",
      );
    }
    // An old, canceled request must not expire a newer authenticated session.
    signal.throwIfAborted();
  } catch (error) {
    if (callerSignal?.aborted) throw callerSignal.reason;
    if (deadline.aborted)
      throw new ApiError(
        "请求超时，结果暂未确认。请刷新记录核对后再重试。",
        0,
        "request_timeout",
      );
    if (error instanceof ApiError) throw error;
    throw new ApiError("无法连接服务，请检查网络后重试。", 0, "network_error");
  }
  if (!response.ok) {
    if (response.status === 401 && !path.includes("/passport/"))
      window.dispatchEvent(new Event("xboard:unauthenticated"));
    throw new ApiError(
      result.error?.message ?? "请求失败，请稍后重试。",
      response.status,
      result.error?.code ?? "request_failed",
      result.error?.request_id,
    );
  }
  return result.data;
}
export const api = {
  get: <T>(path: string, signal?: AbortSignal) =>
    request<T>(path, signal ? { signal } : {}),
  post: <T = boolean>(path: string, data: unknown = {}) =>
    request<T>(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
};
export const USER = "/api/v1/user";
export const ADMIN = "/api/v2/admin";
export const PASSPORT = "/api/v1/passport/auth";

export type ResetPolicy =
  "monthly" | "never" | "first_day_month" | "first_day_year" | "yearly";
export type PlanResetPolicy = ResetPolicy | "inherit";
export interface TrafficResetEvent {
  id: string | number;
  user_id: number;
  source: "cron" | "order" | "admin";
  used_upload: number;
  used_download: number;
  reset_policy: ResetPolicy;
  created_at: number;
}
export interface AdminTrafficResetEvent extends TrafficResetEvent {
  actor_id: number | null;
  note: string | null;
}
export interface UserProfile extends User {
  telegram_id: number | null;
  next_reset_at: number | null;
  reset_traffic_method: ResetPolicy;
  reset_day?: number;
  reset_month?: number;
  speed_limit: number;
}

export interface SiteConfig {
  site_name: string;
  site_description: string;
  logo: string;
  registration_open: boolean;
  email_whitelist_enable?: boolean;
  email_whitelist_suffix?: string[];
}
export interface AdminConfig extends SiteConfig {
  show_info_to_server_enable: boolean;
  show_protocol_to_server_enable: boolean;
  site: import("@xboard/contracts").SiteSettings;
  reset_traffic_method: ResetPolicy;
  server_push_interval: number;
  server_pull_interval: number;
}
export interface RenewalPreview {
  code_info: {
    name: string;
    plan_id: number;
    plan_name: string;
    days: number;
    reset_traffic: boolean;
    expires_at: number | null;
  };
  reward_preview: {
    expire_days: number;
    expired_at: number | null;
    reset_package: boolean;
  };
  can_redeem: boolean;
  reason: string | null;
  config_version: number;
}
export interface RenewalRedemption {
  id: number;
  code_hint: string;
  name: string;
  plan_id: number;
  plan_name: string;
  days: number;
  old_expired_at: number;
  new_expired_at: number;
  reset_traffic: boolean;
  created_at: number;
}
export interface RenewalCode {
  id: number;
  batch_id: string;
  name: string;
  plan_id: number;
  plan_name: string;
  days: number;
  reset_traffic: boolean;
  max_uses: number;
  per_user_limit: number;
  bound_user_id: number | null;
  starts_at: number | null;
  ends_at: number | null;
  enabled: boolean;
  used_count: number;
  code_hint: string;
  revision: number;
  created_at: number;
}
export interface RenewalCodeBatch {
  batch_id: string;
  replayed: boolean;
  codes: { id: number; code: string; code_hint: string }[];
}
export interface RenewalUsage extends RenewalRedemption {
  user_id: number;
  email: string;
}
export interface RenewalBatchSummary {
  batch_id: string;
  name: string;
  actor_id: number;
  quantity: number;
  created_at: number;
  enabled_count: number;
  used_count: number;
}
export interface SubscribeInfo {
  subscribe_url: string;
  uuid?: string;
  transfer_enable: number;
  u: number;
  d: number;
  expired_at: number | null;
}
export interface TrafficDay {
  day: number;
  u: number;
  d: number;
}
export interface UserTrafficLog {
  record_at: number;
  server_rate: number;
  raw_u: number;
  raw_d: number;
  u: number;
  d: number;
}
export interface Session {
  current: boolean;
  id: string;
  user_agent: string;
  created_at: number;
  expires_at: number;
}

export interface AdminUser extends UserProfile {
  remarks: string;
  plan_name: string | null;
  group_name: string | null;
  online_count: number;
  config_version: number;
  group_id: number | null;
  banned: number;
  created_at: number;
}
export type AdminUserDetail = AdminUser;
export interface UserServiceSnapshot {
  plan_id: number | null;
  group_id: number | null;
  transfer_enable: number;
  expired_at: number | null;
  speed_limit: number;
  device_limit: number;
  reset_traffic_method: ResetPolicy;
  u: number;
  d: number;
  next_reset_at: number | null;
  reset_day: number | null;
  reset_month: number | null;
  service_generation: number;
  config_version: number;
}
export interface UserServiceUpdate {
  id: number;
  config_version: number;
  request_id: string;
  note: string;
  plan_id: number | null;
  group_id: number | null;
  transfer_enable: number;
  expired_at: number | null;
  speed_limit: number;
  device_limit: number;
  reset_traffic_method: ResetPolicy;
  reset_usage: boolean;
}
export interface UserServiceEvent {
  id: number | string;
  user_id: number;
  actor_id: number;
  request_id: string;
  note: string;
  before: UserServiceSnapshot;
  after: UserServiceSnapshot;
  created_at: number;
}
export interface Group {
  id: number;
  name: string;
}
export interface GroupDetail extends Group {
  users_count: number;
  server_count: number;
}

export interface AdminPlan extends Plan {
  users_count: number;
  group_id: number;
  reset_traffic_method: PlanResetPolicy;
  renew: number;
  sort: number;
}
export type ProtocolSettings = ReturnType<typeof protocolSettings.parse>;
export interface RealityKeys {
  private_key: string;
  public_key: string;
  short_id: string;
}
export interface Shadowsocks2022Key {
  server_key: string;
}
export interface AdminNode {
  code: string | null;
  online: number;
  transfer_enable: number;
  id: number;
  subscription_id: string;
  revision: number;
  u: number;
  d: number;
  traffic_revision: number;
  traffic_reset_at: number | null;
  deleted_at: number | null;
  parent_id: number | null;
  route_ids: number[];
  rate_time_enable: number;
  rate_time_ranges: { start: string; end: string; rate_bps: number }[];
  machine_id: number | null;
  name: string;
  type: SubscriptionNode["protocol"];
  host: string;
  port: number;
  server_port: number;
  group_ids: number[];
  tags: string[];
  protocol_settings: ProtocolSettings;
  rate_bps: number;
  show: number;
  enabled: number;
  sort: number;
  last_seen_at: number | null;
  has_token: boolean;
}

export interface AdminNotice extends Notice {
  show: number;
  sort: number;
  revision: number;
  updated_at: number;
}
export interface Overview {
  users: number;
  active_users: number;
  servers: number;
  online_servers: number;
  renewals_today: number;
  plans: number;
  online_users: number;
  today_traffic: number;
}
export interface AuditLog {
  id: number;
  actor_id: number | null;
  action: string;
  target: string;
  detail: string;
  created_at: number;
}

export interface KnowledgeArticle {
  id: number;
  language: string;
  revision: number;
  title: string;
  category: string;
  content: string;
  updated_at: number;
  show?: number | boolean;
  sort?: number;
}
export type { User, Plan, Notice, SubscriptionNode };

export type ScheduledJobName = "traffic_reset" | "cleanup";
export interface ScheduledJobState {
  job: ScheduledJobName;
  status:
    "never" | "running" | "succeeded" | "partial" | "failed" | "abandoned";
  last_started_at: number | null;
  last_finished_at: number | null;
  duration_ms: number | null;
  last_error_code: string | null;
  counts: Record<string, number>;
  consecutive_failures: number;
  total_runs: number;
  total_failures: number;
  lease_until: number | null;
  running: boolean;
}
export interface JobRunResult {
  job: ScheduledJobName;
  run_id: string | null;
  status: "succeeded" | "partial" | "failed" | "skipped";
  counts: Record<string, number>;
  error_code: string | null;
}
export interface SystemStatus {
  server_time: number;
  jobs: ScheduledJobState[];
  backlog: Record<string, { count: number; capped: boolean }>;
}

export interface MachineLoad {
  cpu: number;
  mem: { total: number; used: number };
  swap: { total: number; used: number };
  disk: { total: number; used: number };
  net?: { in_speed: number; out_speed: number };
  updated_at: number;
}
export interface Machine {
  id: number;
  name: string;
  notes: string | null;
  is_active: boolean;
  last_seen_at: number | null;
  load_status: MachineLoad | null;
  servers_count: number;
  created_at: number;
  updated_at: number;
}
export interface MachineDirectory {
  summary: {
    total: number;
    online: number;
    offline: number;
    high_load: number;
    nodes: number;
  };
  items: (Machine & {
    status: "online" | "offline" | "inactive" | "never";
    high_load: boolean;
  })[];
  total: number;
  page: number;
  per_page: number;
}
export interface MachineCredential {
  id: number;
  token: string;
  install_command: string;
}
export interface MachineNode {
  id: number;
  name: string;
  type: string;
  host: string;
  port: number;
  show: number;
  enabled: number;
  sort: number;
  machine_id: number;
}
export interface MachineLoadSample {
  cpu: number;
  mem_total: number;
  mem_used: number;
  disk_total: number;
  disk_used: number;
  net_in_speed: number | null;
  net_out_speed: number | null;
  recorded_at: number;
}
