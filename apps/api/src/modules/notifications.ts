import { Hono } from "hono";
import { z } from "zod";
import {
  notificationPreferencesInput,
  mailCampaignInput,
} from "@xboard/contracts";
import type { AppEnv, Env } from "../env";
import { ApiError, body, db, digest, now, page } from "../lib";
import { mailAvailable, notificationSender } from "./mail";

export const notificationUserRoutes = new Hono<AppEnv>();
export const notificationAdminRoutes = new Hono<AppEnv>();
const preferences = async (env: Env, uid: number) => {
  const row = await db(env).first<{
    revision: number;
    remind_expire: number;
    remind_traffic: number;
    announcements: number;
    email_verified: number;
  }>(
    `SELECT COALESCE(p.revision,1) AS revision,COALESCE(p.remind_expire,1) AS remind_expire,COALESCE(p.remind_traffic,1) AS remind_traffic,
  COALESCE(p.announcements,0) AS announcements,u.email_verified_at IS NOT NULL AS email_verified
  FROM v2_user u LEFT JOIN notification_preferences p ON p.user_id=u.id WHERE u.id=?`,
    [uid],
  );
  if (!row) throw new ApiError(404, "用户不存在");
  return {
    ...row,
    remind_expire: !!row.remind_expire,
    remind_traffic: !!row.remind_traffic,
    announcements: !!row.announcements,
    email_verified: !!row.email_verified,
    mail_available: mailAvailable(env),
  };
};
notificationUserRoutes.get("/notification/preferences", async (c) =>
  c.json({ data: await preferences(c.env, c.get("user").id) }),
);
notificationUserRoutes.post("/notification/preferences", async (c) => {
  const input = await body(c, notificationPreferencesInput),
    d = db(c.env),
    uid = c.get("user").id;
  const result = await d.batch([
    d.statement(
      "INSERT INTO notification_preferences(user_id) VALUES(?) ON CONFLICT(user_id) DO NOTHING",
      [uid],
    ),
    d.statement(
      "UPDATE notification_preferences SET revision=revision+1,remind_expire=?,remind_traffic=?,announcements=?,updated_at=unixepoch() WHERE user_id=? AND revision=?",
      [
        +input.remind_expire,
        +input.remind_traffic,
        +input.announcements,
        uid,
        input.revision,
      ],
    ),
    // Revocation fences messages that have not started delivery; an external in-flight request cannot be recalled.
    d.statement(
      `UPDATE mail_outbox SET status='expired',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
      WHERE status IN('pending','retry') AND notification_id IN(SELECT e.id FROM notification_event e JOIN notification_preferences p ON p.user_id=e.user_id
      WHERE p.user_id=? AND ((e.kind='expiry' AND p.remind_expire=0) OR (e.kind='traffic' AND p.remind_traffic=0) OR (e.kind='campaign' AND p.announcements=0)) LIMIT 200)`,
      [uid],
    ),
  ]);
  if (!result[1]?.meta.changes)
    throw new ApiError(
      409,
      "通知偏好已变更，请刷新后重试",
      "preferences_changed",
    );
  return c.json({ data: await preferences(c.env, uid) });
});
notificationAdminRoutes.post("/mail/campaign", async (c) => {
  const input = await body(c, mailCampaignInput),
    d = db(c.env),
    actor = c.get("user").id,
    hash = await digest(JSON.stringify(input));
  if (!mailAvailable(c.env))
    throw new ApiError(503, "请先配置邮件服务", "mail_unavailable");
  try {
    await d.run(
      `INSERT INTO mail_campaign(id,actor_id,request_hash,subject,content,audience,user_ids,max_user_id)
      VALUES(?,?,?,?,?,?,?,(SELECT COALESCE(MAX(id),0) FROM v2_user)) ON CONFLICT(id) DO NOTHING`,
      [
        input.request_id,
        actor,
        hash,
        input.subject,
        input.content,
        input.audience,
        JSON.stringify(input.user_ids),
      ],
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("campaign_conflict"))
      throw new ApiError(
        409,
        "请求编号已被其它邮件使用",
        "request_id_conflict",
      );
    if (message.includes("campaign_limit"))
      throw new ApiError(429, "最多允许 10 个待展开的群发任务");
    throw error;
  }
  return c.json({ data: { id: input.request_id } }, 201);
});
notificationAdminRoutes.get("/mail/campaigns", async (c) =>
  c.json({
    data: await db(c.env).all(
      `SELECT c.id,c.subject,c.audience,c.state,c.created_at,c.completed_at,c.cursor,
  (SELECT COUNT(*) FROM notification_event e WHERE e.campaign_id=c.id) AS recipient_count,
  (SELECT COUNT(*) FROM notification_event e WHERE e.campaign_id=c.id AND e.status='queued') AS pending,
  (SELECT COUNT(*) FROM notification_event e WHERE e.campaign_id=c.id AND e.status='sent') AS sent,
  (SELECT COUNT(*) FROM notification_event e WHERE e.campaign_id=c.id AND e.status='failed') AS failed,
  (SELECT COUNT(*) FROM notification_event e WHERE e.campaign_id=c.id AND e.status='expired') AS expired
  FROM mail_campaign c ORDER BY c.created_at DESC,c.id LIMIT 50 OFFSET ?`,
      [page(c)],
    ),
  }),
);
notificationAdminRoutes.post("/mail/cancel", async (c) => {
  const { id } = await body(c, z.strictObject({ id: z.uuid() })),
    d = db(c.env);
  if (!(await d.first("SELECT id FROM mail_campaign WHERE id=?", [id])))
    throw new ApiError(404, "群发任务不存在");
  await d.batch([
    d.statement(
      "UPDATE mail_campaign SET state='cancelled',content=NULL,completed_at=COALESCE(completed_at,unixepoch()) WHERE id=? AND state<>'cancelled'",
      [id],
    ),
    d.statement(
      "UPDATE notification_event SET status='expired',finished_at=unixepoch() WHERE id IN(SELECT id FROM notification_event WHERE campaign_id=? AND mail_id IS NULL AND status='queued' LIMIT 200)",
      [id],
    ),
    d.statement(
      `UPDATE mail_outbox SET status='expired',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
      WHERE status IN('pending','retry') AND notification_id IN(SELECT id FROM notification_event WHERE campaign_id=? AND status='queued' LIMIT 200)`,
      [id],
    ),
  ]);
  return c.json({ data: true });
});

const eligible = `u.banned=0 AND u.archived_at IS NULL AND u.email_verified_at IS NOT NULL`;
const consent = `((e.kind='expiry' AND COALESCE(p.remind_expire,1)=1 AND u.plan_id IS NOT NULL AND u.expired_at>unixepoch() AND u.expired_at<=unixepoch()+86400 AND e.id='expiry:'||u.id||':'||u.service_generation||':'||u.expired_at) OR (e.kind='traffic' AND COALESCE(p.remind_traffic,1)=1 AND u.plan_id IS NOT NULL AND (u.expired_at IS NULL OR u.expired_at>unixepoch()) AND u.transfer_enable>0 AND u.u+u.d<u.transfer_enable AND u.u+u.d>=u.transfer_enable-u.transfer_enable/5 AND e.id='traffic:'||u.id||':'||u.service_generation||':'||u.traffic_epoch) OR (e.kind='campaign' AND COALESCE(p.announcements,0)=1 AND EXISTS(SELECT 1 FROM mail_campaign c WHERE c.id=e.campaign_id AND c.state<>'cancelled')))`;
/** Stable event keys survive payload erasure and outbox retention, so delivery never repeats on a new Cron run. */
export async function prepareNotifications(
  env: Env,
): Promise<Record<string, number>> {
  if (!mailAvailable(env)) return { notifications_queued: 0 };
  const d = db(env),
    time = now();
  await d.run(
    "INSERT INTO notification_scan(id) VALUES(1) ON CONFLICT(id) DO NOTHING",
  );
  const scan = (await d.first<{ cursor: number }>(
    "SELECT cursor FROM notification_scan WHERE id=1",
  ))!;
  const scanUsers = await d.all<{ id: number }>(
    "SELECT id FROM v2_user WHERE id>? ORDER BY id LIMIT 100",
    [scan.cursor],
  );
  const scanEnd = scanUsers.at(-1)?.id ?? scan.cursor;
  const nextCursor = scanUsers.length < 100 ? 0 : scanEnd;
  const queued = await d.batch([
    d.statement(`INSERT INTO notification_event(id,user_id,kind)
      SELECT 'expiry:'||u.id||':'||u.service_generation||':'||u.expired_at,u.id,'expiry'
      FROM v2_user u LEFT JOIN notification_preferences p ON p.user_id=u.id
      WHERE ${eligible} AND u.plan_id IS NOT NULL AND u.expired_at>unixepoch() AND u.expired_at<=unixepoch()+86400 AND COALESCE(p.remind_expire,1)=1
      AND u.id>${scan.cursor} AND u.id<=${scanEnd} AND EXISTS(SELECT 1 FROM notification_scan WHERE id=1 AND cursor=${scan.cursor})
      AND NOT EXISTS(SELECT 1 FROM notification_event WHERE id='expiry:'||u.id||':'||u.service_generation||':'||u.expired_at)
      ORDER BY u.expired_at,u.id LIMIT 100 ON CONFLICT(id) DO NOTHING`),
    d.statement(`INSERT INTO notification_event(id,user_id,kind)
      SELECT 'traffic:'||u.id||':'||u.service_generation||':'||u.traffic_epoch,u.id,'traffic'
      FROM v2_user u LEFT JOIN notification_preferences p ON p.user_id=u.id
      WHERE ${eligible} AND u.plan_id IS NOT NULL AND (u.expired_at IS NULL OR u.expired_at>unixepoch())
      AND u.transfer_enable>0 AND u.u+u.d<u.transfer_enable AND u.u+u.d>=u.transfer_enable-u.transfer_enable/5 AND COALESCE(p.remind_traffic,1)=1
      AND u.id>${scan.cursor} AND u.id<=${scanEnd} AND EXISTS(SELECT 1 FROM notification_scan WHERE id=1 AND cursor=${scan.cursor})
      AND NOT EXISTS(SELECT 1 FROM notification_event WHERE id='traffic:'||u.id||':'||u.service_generation||':'||u.traffic_epoch)
      ORDER BY u.id LIMIT 100 ON CONFLICT(id) DO NOTHING`),
    d.statement(
      "UPDATE mail_campaign SET state='cancelled',content=NULL,completed_at=unixepoch() WHERE id IN(SELECT id FROM mail_campaign WHERE state='queued' AND created_at<unixepoch()-604800 LIMIT 10)",
    ),
    d.statement(
      "UPDATE notification_scan SET cursor=? WHERE id=1 AND cursor=?",
      [nextCursor, scan.cursor],
    ),
    d.statement(`UPDATE mail_outbox SET status='expired',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
      WHERE id IN(SELECT m.id FROM mail_outbox m JOIN notification_event e ON e.id=m.notification_id
        JOIN v2_user u ON u.id=e.user_id LEFT JOIN notification_preferences p ON p.user_id=u.id
        WHERE m.status IN('pending','retry') AND NOT(${eligible} AND ${consent}) LIMIT 200)`),
  ]);
  // A persisted scan cursor is advanced in the same transaction as recipient creation.
  const campaign = await d.first<{
    id: string;
    cursor: number;
    max_user_id: number;
  }>(
    "SELECT id,cursor,max_user_id FROM mail_campaign WHERE state='queued' ORDER BY created_at,id LIMIT 1",
  );
  let expanded = 0;
  if (campaign) {
    const range = await d.all<{ id: number }>(
      "SELECT id FROM v2_user WHERE id>? AND id<=? ORDER BY id LIMIT 100",
      [campaign.cursor, campaign.max_user_id],
    );
    const end = range.at(-1)?.id ?? campaign.max_user_id,
      finished = range.length < 100 || end === campaign.max_user_id;
    const result = await d.batch([
      d.statement(
        `INSERT INTO notification_event(id,user_id,kind,campaign_id)
        SELECT 'campaign:'||c.id||':'||u.id,u.id,'campaign',c.id FROM mail_campaign c JOIN v2_user u ON u.id>? AND u.id<=?
        LEFT JOIN notification_preferences p ON p.user_id=u.id WHERE c.id=? AND c.cursor=? AND c.state='queued'
        AND ${eligible} AND COALESCE(p.announcements,0)=1 AND (c.audience='all' OR (c.audience='active' AND u.plan_id IS NOT NULL AND (u.expired_at IS NULL OR u.expired_at>unixepoch()))
        OR (c.audience='selected' AND u.id IN(SELECT value FROM json_each(c.user_ids)))) ON CONFLICT(id) DO NOTHING`,
        [campaign.cursor, end, campaign.id, campaign.cursor],
      ),
      d.statement(
        "UPDATE mail_campaign SET cursor=?,state=CASE WHEN ? THEN 'completed' ELSE state END,completed_at=CASE WHEN ? THEN unixepoch() ELSE NULL END WHERE id=? AND cursor=? AND state='queued'",
        [end, +finished, +finished, campaign.id, campaign.cursor],
      ),
    ]);
    expanded = result[0]?.meta.changes ?? 0;
  }
  // Materialize at most 20 payloads. Event identity contains no secrets or message text.
  const events = await d.all<{
    id: string;
    kind: "expiry" | "traffic" | "campaign";
    user_id: number;
    subject: string | null;
    content: string | null;
  }>(`SELECT e.id,e.kind,e.user_id,c.subject,c.content
    FROM notification_event e JOIN v2_user u ON u.id=e.user_id LEFT JOIN mail_campaign c ON c.id=e.campaign_id
    WHERE e.status='queued' AND e.kind IN('expiry','traffic','campaign') AND e.mail_id IS NULL ORDER BY e.created_at,e.id LIMIT 20`);
  let outbox = 0;
  for (const event of events) {
    // Freeze at materialization, then retries reuse the identical outbox payload.
    const { subject, content } =
      event.kind === "campaign"
        ? { subject: event.subject ?? "站点通知", content: event.content ?? "" }
        : event.kind === "expiry"
          ? {
              subject: "套餐即将到期",
              content:
                "你的套餐将在 24 小时内到期。请登录用户中心查看有效期，并按管理员提供的方式续期。",
            }
          : {
              subject: "套餐流量即将用尽",
              content:
                "你的套餐流量使用已达到 80%。请登录用户中心查看流量与重置时间。",
            };
    const result = await d.batch([
      d.statement(
        `INSERT INTO mail_outbox(id,notification_id,from_email,to_email,subject,body,available_at,expires_at,created_at)
        SELECT 'notify/'||e.id,e.id,?,u.email,?,?,unixepoch(),unixepoch()+82800,unixepoch()
        FROM notification_event e JOIN v2_user u ON u.id=e.user_id LEFT JOIN notification_preferences p ON p.user_id=u.id
        WHERE e.id=? AND e.status='queued' AND e.mail_id IS NULL AND ${eligible} AND ${consent}
        AND (e.kind<>'campaign' OR EXISTS(SELECT 1 FROM mail_campaign c WHERE c.id=e.campaign_id AND c.content IS NOT NULL AND c.state<>'cancelled'))
        ON CONFLICT(id) DO NOTHING`,
        [notificationSender(env), subject, content, event.id],
      ),
      d.statement(
        "UPDATE notification_event SET mail_id='notify/'||id WHERE id=? AND mail_id IS NULL AND EXISTS(SELECT 1 FROM mail_outbox WHERE notification_id=notification_event.id)",
        [event.id],
      ),
      d.statement(
        "UPDATE notification_event SET status='expired',finished_at=unixepoch() WHERE id=? AND mail_id IS NULL AND status='queued'",
        [event.id],
      ),
    ]);
    outbox += result[0]?.meta.changes ?? 0;
  }
  await d.run(
    "UPDATE mail_campaign SET content=NULL WHERE id IN(SELECT c.id FROM mail_campaign c WHERE c.state<>'queued' AND c.content IS NOT NULL AND NOT EXISTS(SELECT 1 FROM notification_event e WHERE e.campaign_id=c.id AND e.status='queued' AND e.mail_id IS NULL) LIMIT 10)",
  );
  // No growing payload retention: events deliberately retain only compact deduplication evidence.
  return {
    reminders_created:
      (queued[0]?.meta.changes ?? 0) + (queued[1]?.meta.changes ?? 0),
    campaign_recipients: expanded,
    notifications_queued: outbox,
    observed_at: time,
  };
}

/** Re-check consent/account status immediately before invoking the provider. */
export async function notificationCanSend(
  env: Env,
  id: string,
): Promise<boolean> {
  return !!(await db(env).first(
    `SELECT e.id FROM notification_event e JOIN v2_user u ON u.id=e.user_id
    LEFT JOIN notification_preferences p ON p.user_id=u.id WHERE e.id=? AND e.status='queued' AND ${eligible} AND ${consent}`,
    [id],
  ));
}
