import type { Miniflare } from "miniflare";
import assert from "node:assert/strict";

export type TestDatabase = Awaited<ReturnType<Miniflare["getD1Database"]>>;
export type SqlValue = string | number | null;
export type SqlRow = Record<string, unknown>;

export function required<T>(
  value: T | null | undefined,
  message = "Expected fixture value",
): T {
  assert.ok(value !== null && value !== undefined, message);
  return value;
}

export interface QueryPlanStep {
  id: number;
  parent: number;
  notused: number;
  detail: string;
}

export interface D1StatementMetrics {
  sql: string;
  read: number;
  written: number;
  changes: number;
  plan?: QueryPlanStep[];
}

export interface ApiEnvelope<T> {
  data: T;
  error?: { code: string; message: string; request_id: string };
}
