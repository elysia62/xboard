import { Hono } from "hono";
import { z } from "zod";
import { id } from "@xboard/contracts";
import type { AppEnv, Env } from "../env";
import { ApiError, body, db, now, page, queryId } from "../lib";
import { nextScheduledReset, type ResetSchedule } from "../lib/reset-calendar";

export async function resetDueTraffic(
  env: Env,
  time = now(),
): Promise<{ processed: number; failed: number }> {
  const d = db(env);
  const users = await d.all<ResetSchedule & { id: number }>(
    "SELECT id,next_reset_at,reset_day,reset_month,reset_policy FROM v2_user WHERE next_reset_at<=? AND reset_retry_at<=? AND reset_policy<>'never' AND plan_id IS NOT NULL AND banned=0 AND expired_at>? ORDER BY next_reset_at,id LIMIT 20",
    [time, time, time],
  );
  let processed = 0,
    failed = 0;
  const statements: D1PreparedStatement[] = [];
  const retries: D1PreparedStatement[] = [];
  for (const u of users) {
    let next: number;
    try {
      next = nextScheduledReset(u, time);
    } catch {
      failed++;
      retries.push(
        d.statement(
          "UPDATE v2_user SET reset_retry_at=?,reset_error_code='invalid_reset_schedule' WHERE id=? AND next_reset_at=? AND reset_policy=?",
          [time + 3600, u.id, u.next_reset_at, u.reset_policy],
        ),
      );
      continue;
    }
    // Recheck eligibility and the selected boundary inside the write transaction.
    statements.push(
      d.statement(
        `INSERT INTO traffic_reset_log(user_id,reset_key,scheduled_at,next_reset_at,created_at)
       SELECT id,?,?,?,? FROM v2_user WHERE id=? AND next_reset_at=? AND reset_policy=?
       AND plan_id IS NOT NULL AND banned=0
       AND expired_at>? ON CONFLICT(user_id,reset_key) DO NOTHING`,
        [
          "cron:" + u.next_reset_at,
          u.next_reset_at,
          next,
          time,
          u.id,
          u.next_reset_at,
          u.reset_policy,
          time,
        ],
      ),
    );
  }
  if (statements.length || retries.length) {
    const results = await d.batch([...retries, ...statements]);
    for (const result of results.slice(retries.length))
      if (result.meta.changes > 0) processed++;
  }
  return { processed, failed };
}

const publicFields =
  "id,user_id,source,used_upload,used_download,reset_policy,created_at";
export const userTrafficRoutes = new Hono<AppEnv>();
userTrafficRoutes.get("/traffic/resetLogs", async (c) =>
  c.json({
    data: await db(c.env).all(
      `SELECT ${publicFields} FROM traffic_reset_event WHERE user_id=? ORDER BY id DESC LIMIT 50 OFFSET ?`,
      [c.get("user").id, page(c)],
    ),
  }),
);

export const adminTrafficRoutes = new Hono<AppEnv>();
adminTrafficRoutes.get("/user/resetLogs", async (c) =>
  c.json({
    data: await db(c.env).all(
      `SELECT ${publicFields},actor_id,note FROM traffic_reset_event WHERE user_id=? ORDER BY id DESC LIMIT 50 OFFSET ?`,
      [queryId(c), page(c)],
    ),
  }),
);
adminTrafficRoutes.post("/user/resetTraffic", async (c) => {
  const v = await body(
    c,
    z.object({
      id,
      request_id: z.uuid(),
      reason: z.string().trim().min(5).max(500),
    }),
  );
  const d = db(c.env),
    key = "admin:" + v.request_id;
  await d.run(
    `INSERT INTO traffic_reset_event(request_key,user_id,source,used_upload,used_download,reset_policy,actor_id,note)
     SELECT ?,id,'admin',u,d,reset_policy,?,? FROM v2_user WHERE id=? ON CONFLICT(request_key) DO NOTHING`,
    [key, c.get("user").id, v.reason, v.id],
  );
  const event = await d.first<{
    user_id: number;
    note: string;
    actor_id: number;
  }>(
    "SELECT user_id,note,actor_id FROM traffic_reset_event WHERE request_key=?",
    [key],
  );
  if (!event) throw new ApiError(404, "用户不存在");
  if (
    event.user_id !== v.id ||
    event.note !== v.reason ||
    event.actor_id !== c.get("user").id
  )
    throw new ApiError(409, "请求编号已被另一项重置使用");
  return c.json({ data: true });
});
