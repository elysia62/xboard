import type { Context } from "hono";
import type { z } from "zod";
import { Database, type UserRow } from "@xboard/database";
import type { AppEnv, Env } from "./env";
import { REVISION_CACHE_TTL } from "./lib/cache-policy";

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 502 | 503,
    message: string,
    readonly code = "request_failed",
  ) {
    super(message);
  }
}
export const now = () => Math.floor(Date.now() / 1000);
export const db = (env: Env) => new Database(env.DB);
export const randomToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
export async function digest(text: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function constantEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
/** If-None-Match uses weak comparison for GET/HEAD and permits an ETag list. */
export function matchesEtag(value: string | undefined, etag: string): boolean {
  return (
    !!value &&
    value.split(",").some((part) => {
      const tag = part.trim();
      return tag === "*" || tag.replace(/^W\//, "") === etag;
    })
  );
}
export async function body<T extends z.ZodType>(
  c: Context<AppEnv>,
  schema: T,
): Promise<z.output<T>> {
  let input: unknown;
  try {
    input = c.req
      .header("content-type")
      ?.includes("application/x-www-form-urlencoded")
      ? Object.fromEntries(new URLSearchParams(await c.req.text()))
      : await c.req.json();
  } catch {
    throw new ApiError(400, "请求体不是有效的 JSON", "invalid_body");
  }
  return schema.parse(input);
}
/** Read current identity/entitlements explicitly; archived columns stay outside runtime objects. */
export const userColumns =
  "u.id,u.email,u.telegram_id,u.password,u.uuid,u.token,u.plan_id,u.group_id,u.transfer_enable,u.u,u.d,u.expired_at,u.next_reset_at,u.reset_day,u.reset_month,u.reset_policy,u.reset_traffic_method,u.speed_limit,u.device_limit,u.banned,u.is_admin,u.config_version,u.traffic_epoch,u.service_started_at,u.service_generation,u.created_at";
export function publicUser(u: UserRow) {
  return {
    id: u.id,
    email: u.email,
    telegram_id: u.telegram_id,
    plan_id: u.plan_id,
    transfer_enable: u.transfer_enable,
    u: u.u,
    d: u.d,
    expired_at: u.expired_at,
    next_reset_at: u.next_reset_at,
    reset_traffic_method: u.reset_policy,
    reset_day: u.reset_day,
    reset_month: u.reset_month,
    speed_limit: u.speed_limit,
    device_limit: u.device_limit,
    is_admin: u.is_admin,
  };
}
export function available(u: UserRow): boolean {
  return (
    !u.banned &&
    u.plan_id !== null &&
    (u.expired_at === null || u.expired_at > now()) &&
    u.u < u.transfer_enable - u.d
  );
}
export async function settings(env: Env): Promise<Record<string, unknown>> {
  const d = db(env),
    revision = await d.first<{ value: number }>(
      "SELECT value FROM revisions WHERE key='settings'",
    );
  const key = "settings:v1:" + (revision?.value ?? 0);
  try {
    const cached = await env.CACHE.get<Record<string, unknown>>(key, "json");
    if (cached) return cached;
  } catch {
    /* D1 remains authoritative. */
  }
  const rows = await d.all<{ key: string; value: string }>(
    "SELECT key,value FROM v2_settings",
  );
  const result = Object.fromEntries(
    rows.map((row) => [row.key, JSON.parse(row.value) as unknown]),
  );
  try {
    await env.CACHE.put(key, JSON.stringify(result), {
      expirationTtl: REVISION_CACHE_TTL,
    });
  } catch {
    /* Best effort. */
  }
  return result;
}
export async function setting<T>(
  env: Env,
  key: string,
  fallback: T,
): Promise<T> {
  const value = (await settings(env))[key];
  return value === undefined ? fallback : (value as T);
}
export function queryId(c: Context<AppEnv>, key = "id"): number {
  const n = Number(c.req.query(key));
  if (!Number.isInteger(n) || n < 1 || n > 2147483647)
    throw new ApiError(422, "无效的资源编号");
  return n;
}
export function page(c: Context<AppEnv>) {
  const n = Number(c.req.query("page") ?? 1);
  return (
    Math.max(0, Math.min(10000, Number.isFinite(n) ? Math.floor(n) - 1 : 0)) *
    50
  );
}
export function audit(
  env: Env,
  actor: number,
  action: string,
  target: string,
  detail: Record<string, unknown> = {},
) {
  return db(env).statement(
    "INSERT INTO audit_log(actor_id,action,target,detail) VALUES(?,?,?,?)",
    [actor, action, target, JSON.stringify(detail)],
  );
}
