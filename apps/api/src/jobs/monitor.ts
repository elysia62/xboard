import { z } from "zod";
import type { Env } from "../env";
import { ApiError, db, now } from "../lib";
import { TRAFFIC_DETAIL_RETENTION_SECONDS } from "../lib/traffic-retention";

export const jobName = z.enum(["traffic_reset", "cleanup", "mail"]);
export type JobName = z.infer<typeof jobName>;
export type JobCounts = Record<string, number>;
export type JobOutcome = {
  processed?: number;
  failed?: number;
  [key: string]: number | undefined;
};
type Source = "cron" | "manual" | "test";
type FinalStatus = "succeeded" | "partial" | "failed";
export interface JobResult {
  job: JobName;
  run_id: string | null;
  status: FinalStatus | "skipped";
  counts: JobCounts;
  error_code: string | null;
}
interface State {
  job: JobName;
  lease_owner: string | null;
  lease_until: number | null;
  next_allowed_at: number;
  last_status: "never" | "running" | FinalStatus | "abandoned";
  last_started_at: number | null;
  last_finished_at: number | null;
  duration_ms: number | null;
  last_error_code: string | null;
  counts: string;
  consecutive_failures: number;
  total_runs: number;
  total_failures: number;
}
const LEASE_SECONDS = 300;
const HISTORY_PER_JOB = 100;
const COUNTER_LIMIT = 1000;
export const resetBacklogWhere =
  "next_reset_at<=unixepoch() AND reset_retry_at<=unixepoch() AND reset_policy<>'never' AND plan_id IS NOT NULL AND banned=0 AND expired_at>unixepoch()";
const backlogQueries = {
  traffic_resets: `SELECT id FROM v2_user WHERE ${resetBacklogWhere}`,
  invalid_reset_schedules:
    "SELECT id FROM v2_user WHERE reset_error_code IS NOT NULL",
  expired_sessions:
    "SELECT token_hash FROM sessions WHERE expires_at<=unixepoch()",
  expired_login_attempts:
    "SELECT bucket FROM login_attempts WHERE expires_at<=unixepoch()",
  stale_online_devices:
    "SELECT rowid FROM online_device WHERE seen_at<=unixepoch()-180",
  expired_traffic_events: `SELECT id FROM traffic_event WHERE created_at<unixepoch()-${TRAFFIC_DETAIL_RETENTION_SECONDS}`,
  pending_mail:
    "SELECT id FROM mail_outbox WHERE status IN ('pending','retry','sending')",
  failed_mail: "SELECT id FROM mail_outbox WHERE status='failed'",
  pending_notifications:
    "SELECT id FROM notification_event WHERE status='queued' AND mail_id IS NULL",
  pending_campaigns: "SELECT id FROM mail_campaign WHERE state='queued'",
} as const;
type BacklogName = keyof typeof backlogQueries;
const jobQueue: Partial<Record<JobName, BacklogName>> = {
  traffic_reset: "traffic_resets",
  cleanup: "expired_traffic_events",
  mail: "pending_mail",
};
async function queueCount(env: Env, job: JobName): Promise<JobCounts> {
  const key = jobQueue[job];
  if (!key) return {};
  const n =
    (
      await db(env).first<{ n: number }>(
        `SELECT COUNT(*) AS n FROM (${backlogQueries[key]} LIMIT ${COUNTER_LIMIT + 1})`,
      )
    )?.n ?? 0;
  return {
    backlog: Math.min(n, COUNTER_LIMIT),
    backlog_capped: +(n > COUNTER_LIMIT),
  };
}
function errorCategory(error: unknown): { code: string; kind: string } {
  if (error instanceof ApiError)
    return {
      code: error.status >= 500 ? "upstream_unavailable" : "job_request_failed",
      kind: "ApiError",
    };
  if (error instanceof Error) {
    if (error.message.includes("D1_ERROR") || error.message.includes("SQLITE"))
      return { code: "database_error", kind: "DatabaseError" };
    const kind = [
      "TypeError",
      "RangeError",
      "SyntaxError",
      "TimeoutError",
      "AbortError",
      "ZodError",
    ].includes(error.name)
      ? error.name
      : "Error";
    return {
      code:
        kind === "TimeoutError" || kind === "AbortError"
          ? "job_timeout"
          : "job_failed",
      kind,
    };
  }
  return { code: "job_failed", kind: "UnknownError" };
}
function safeCounts(counts: JobOutcome | void): JobCounts {
  return Object.fromEntries(
    Object.entries(counts ?? {}).filter(
      ([key, value]) =>
        /^[a-z][a-z0-9_]{0,48}$/.test(key) &&
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0,
    ),
  ) as JobCounts;
}

/** Atomic leases avoid overlapping Cron/manual runs; completion is fenced by the owner token. */
export async function runRecordedJob(
  env: Env,
  job: JobName,
  source: Source,
  task: () => Promise<JobOutcome | void>,
): Promise<JobResult> {
  const d = db(env),
    owner = crypto.randomUUID(),
    wallStart = Date.now();
  const claimed = await d.batch([
    d.statement(
      `INSERT INTO job_state(job,lease_owner,lease_until,next_allowed_at,last_run_id,last_status,last_started_at,total_runs) VALUES(?,?,unixepoch()+?,unixepoch()+30,?,'running',unixepoch(),1)
      ON CONFLICT(job) DO UPDATE SET lease_owner=excluded.lease_owner,lease_until=excluded.lease_until,next_allowed_at=excluded.next_allowed_at,last_run_id=excluded.last_run_id,last_status='running',last_started_at=unixepoch(),last_finished_at=NULL,duration_ms=NULL,last_error_code=NULL,last_error_class=NULL,counts='{}',total_runs=job_state.total_runs+1,
      total_failures=job_state.total_failures+CASE WHEN job_state.lease_owner IS NOT NULL THEN 1 ELSE 0 END,consecutive_failures=job_state.consecutive_failures+CASE WHEN job_state.lease_owner IS NOT NULL THEN 1 ELSE 0 END
      WHERE (job_state.lease_until IS NULL OR job_state.lease_until<=unixepoch()) AND (?<>'manual' OR job_state.next_allowed_at<=unixepoch())`,
      [job, owner, LEASE_SECONDS, owner, source],
    ),
    d.statement(
      "UPDATE job_runs SET status='abandoned',finished_at=unixepoch(),duration_ms=max(0,(unixepoch()-started_at)*1000),error_code='lease_expired',error_class='LeaseExpired' WHERE job=? AND status='running' AND EXISTS(SELECT 1 FROM job_state WHERE job=? AND lease_owner=?)",
      [job, job, owner],
    ),
    d.statement(
      "INSERT INTO job_runs(id,job,trigger_source,status,started_at) SELECT ?,?,?,'running',unixepoch() WHERE EXISTS(SELECT 1 FROM job_state WHERE job=? AND lease_owner=?)",
      [owner, job, source, job, owner],
    ),
  ]);
  if (!claimed[2]?.meta.changes) {
    const state = await d.first<State>("SELECT * FROM job_state WHERE job=?", [
      job,
    ]);
    return {
      job,
      run_id: null,
      status: "skipped",
      counts: {},
      error_code:
        state?.lease_until && state.lease_until > now()
          ? "job_busy"
          : "job_cooldown",
    };
  }
  let status: FinalStatus = "succeeded",
    code: string | null = null,
    kind: string | null = null,
    counts: JobCounts = {};
  try {
    const before = await queueCount(env, job);
    const outcome = safeCounts(await task());
    const after = await queueCount(env, job);
    counts = {
      ...outcome,
      ...Object.fromEntries(
        Object.entries(before).map(([k, v]) => [k + "_before", v]),
      ),
      ...Object.fromEntries(
        Object.entries(after).map(([k, v]) => [k + "_after", v]),
      ),
    };
    if ((outcome["failed"] ?? 0) > 0) {
      status = "partial";
      code = "items_failed";
    }
  } catch (error) {
    status = "failed";
    ({ code, kind } = errorCategory(error));
    console.error(
      JSON.stringify({ event: "scheduled_job_failed", job, kind, code }),
    );
  }
  const duration = Math.max(0, Date.now() - wallStart),
    failed = +(status !== "succeeded");
  const result = await d.batch([
    d.statement(
      "UPDATE job_runs SET status=?,finished_at=unixepoch(),duration_ms=?,counts=?,error_code=?,error_class=? WHERE id=? AND status='running' AND EXISTS(SELECT 1 FROM job_state WHERE job=? AND lease_owner=?)",
      [status, duration, JSON.stringify(counts), code, kind, owner, job, owner],
    ),
    d.statement(
      "UPDATE job_state SET lease_owner=NULL,lease_until=NULL,last_status=?,last_finished_at=unixepoch(),duration_ms=?,counts=?,last_error_code=?,last_error_class=?,total_failures=total_failures+?,consecutive_failures=CASE WHEN ?=1 THEN consecutive_failures+1 ELSE 0 END WHERE job=? AND lease_owner=?",
      [
        status,
        duration,
        JSON.stringify(counts),
        code,
        kind,
        failed,
        failed,
        job,
        owner,
      ],
    ),
    d.statement(
      `DELETE FROM job_runs WHERE id IN (SELECT id FROM job_runs WHERE job=? AND status<>'running' ORDER BY rowid DESC LIMIT 200 OFFSET ${HISTORY_PER_JOB})`,
      [job],
    ),
  ]);
  if (!result[0]?.meta.changes)
    return {
      job,
      run_id: owner,
      status: "skipped",
      counts,
      error_code: "lease_lost",
    };
  return { job, run_id: owner, status, counts, error_code: code };
}

export async function operationsStatus(env: Env) {
  const d = db(env),
    time = now();
  const [states, raw] = await Promise.all([
    d.all<State>(
      "SELECT * FROM job_state WHERE job IN ('traffic_reset','cleanup','mail')",
    ),
    d.first<Record<BacklogName, number>>(
      `SELECT ${Object.entries(backlogQueries)
        .map(
          ([name, query]) =>
            `(SELECT COUNT(*) FROM (${query} LIMIT ${COUNTER_LIMIT + 1})) AS ${name}`,
        )
        .join(",")}`,
    ),
  ]);
  const backlog = Object.fromEntries(
    Object.keys(backlogQueries).map((name) => {
      const n = raw?.[name as BacklogName] ?? 0;
      return [
        name,
        { count: Math.min(n, COUNTER_LIMIT), capped: n > COUNTER_LIMIT },
      ];
    }),
  ) as Record<BacklogName, { count: number; capped: boolean }>;
  const jobs = jobName.options.map((job) => {
    const state = states.find((v) => v.job === job),
      running = Boolean(state?.lease_until && state.lease_until > time);
    const abandoned = state?.last_status === "running" && !running;
    return {
      job,
      status: abandoned ? "abandoned" : (state?.last_status ?? "never"),
      last_started_at: state?.last_started_at ?? null,
      last_finished_at: state?.last_finished_at ?? null,
      duration_ms: state?.duration_ms ?? null,
      last_error_code: abandoned
        ? "lease_expired"
        : (state?.last_error_code ?? null),
      counts: state ? (JSON.parse(state.counts) as JobCounts) : {},
      consecutive_failures: state?.consecutive_failures ?? 0,
      total_runs: state?.total_runs ?? 0,
      total_failures: state?.total_failures ?? 0,
      lease_until: state?.lease_until ?? null,
      running,
    };
  });
  return { server_time: time, jobs, backlog };
}
