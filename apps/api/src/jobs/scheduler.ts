import type { Env } from "../env";
import { db, now } from "../lib";
import {
  TRAFFIC_DETAIL_RETENTION_SECONDS,
  TRAFFIC_DETAIL_CLEANUP_LIMIT,
} from "../lib/traffic-retention";
import { flushOutbox } from "../modules/mail";
import { prepareNotifications } from "../modules/notifications";
import { resetDueTraffic } from "../modules/traffic-reset";
import {
  jobName,
  runRecordedJob,
  type JobName,
  type JobCounts,
  type JobResult,
} from "./monitor";

/** Delete bounded, indexed batches; retain daily totals and report identities. */
export async function cleanupExpired(env: Env): Promise<JobCounts> {
  const d = db(env),
    time = now();
  const result = await d.batch([
    d.statement(
      "DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions WHERE expires_at<=? ORDER BY expires_at,token_hash LIMIT 200)",
      [time],
    ),
    d.statement(
      "DELETE FROM login_attempts WHERE bucket IN (SELECT bucket FROM login_attempts WHERE expires_at<=? ORDER BY expires_at,bucket LIMIT 200)",
      [time],
    ),
    d.statement(
      "DELETE FROM online_device WHERE rowid IN (SELECT rowid FROM online_device WHERE seen_at<=? ORDER BY seen_at,rowid LIMIT 200)",
      [time - 180],
    ),
    d.statement(
      `DELETE FROM traffic_event WHERE id IN (SELECT id FROM traffic_event WHERE created_at<? ORDER BY created_at,id LIMIT ${TRAFFIC_DETAIL_CLEANUP_LIMIT})`,
      [time - TRAFFIC_DETAIL_RETENTION_SECONDS],
    ),
  ]);
  return {
    sessions_deleted: result[0]?.meta.changes ?? 0,
    login_attempts_deleted: result[1]?.meta.changes ?? 0,
    online_devices_deleted: result[2]?.meta.changes ?? 0,
    traffic_events_deleted: result[3]?.meta.changes ?? 0,
  };
}
export async function runScheduledJob(
  env: Env,
  job: JobName,
  source: "cron" | "manual" = "cron",
): Promise<JobResult> {
  return runRecordedJob(env, job, source, async () => {
    switch (job) {
      case "traffic_reset":
        return resetDueTraffic(env);
      case "cleanup":
        return cleanupExpired(env);
      case "mail":
        const counts = await prepareNotifications(env);
        await flushOutbox(env);
        return counts;
    }
  });
}
export async function scheduled(env: Env): Promise<void> {
  for (const job of jobName.options) {
    try {
      await runScheduledJob(env, job);
    } catch {
      // Lease/telemetry D1 failures are also isolated so one job cannot starve the others.
      console.error(
        JSON.stringify({
          event: "job_monitor_failed",
          job,
          code: "monitor_unavailable",
        }),
      );
    }
  }
}
