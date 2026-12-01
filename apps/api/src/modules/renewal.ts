import { Hono } from "hono";
import { z } from "zod";
import { id, safeInt } from "@xboard/contracts";
import type { UserRow } from "@xboard/database";
import type { AppEnv, Env } from "../env";
import {
  ApiError,
  audit,
  body,
  db,
  digest,
  now,
  page,
  queryId,
  userColumns,
} from "../lib";

const codeInput = z
  .string()
  .trim()
  .min(32)
  .max(64)
  .transform((value) =>
    value.toUpperCase().replace(/^XB-/, "").replaceAll("-", ""),
  )
  .pipe(z.string().regex(/^[A-F0-9]{32}$/, "请填写完整续费优惠码"));
const checkInput = z.object({ code: codeInput });
const redeemInput = checkInput.extend({
  request_id: z.uuid(),
  config_version: safeInt.min(1),
});
const generationInput = z
  .object({
    request_id: z.uuid(),
    name: z.string().trim().min(1).max(100),
    plan_id: id,
    days: z.number().int().min(1).max(3650),
    quantity: z.number().int().min(1).max(100).default(1),
    max_uses: z.number().int().min(1).max(10000).default(1),
    per_user_limit: z.number().int().min(1).max(10000).default(1),
    bound_user_id: id.nullable().default(null),
    starts_at: safeInt.max(253402300799).nullable().default(null),
    ends_at: safeInt.max(253402300799).nullable().default(null),
    reset_traffic: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.per_user_limit > v.max_uses)
      ctx.addIssue({
        code: "custom",
        path: ["per_user_limit"],
        message: "个人次数不能超过每码总次数",
      });
    if (v.starts_at !== null && v.ends_at !== null && v.starts_at >= v.ends_at)
      ctx.addIssue({
        code: "custom",
        path: ["ends_at"],
        message: "结束时间必须晚于开始时间",
      });
  });
interface CodeRow {
  id: number;
  batch_id: string;
  code_hash: string;
  code_hint: string;
  name: string;
  plan_id: number;
  plan_name: string;
  days: number;
  reset_traffic: number;
  max_uses: number;
  per_user_limit: number;
  bound_user_id: number | null;
  starts_at: number | null;
  ends_at: number | null;
  enabled: number;
  used_count: number;
  revision: number;
  created_at: number;
}
const codeFields = "c.*,b.name,p.name AS plan_name";
async function lookup(env: Env, hash: string) {
  const row = await db(env).first<CodeRow>(
    `SELECT ${codeFields} FROM renewal_code c JOIN renewal_batch b ON b.id=c.batch_id JOIN v2_plan p ON p.id=c.plan_id WHERE c.code_hash=?`,
    [hash],
  );
  if (!row)
    throw new ApiError(422, "续费优惠码无效", "renewal_code_unavailable");
  return row;
}
async function eligibility(
  env: Env,
  u: UserRow,
  code: CodeRow,
): Promise<{ reason: string | null; error: string | null }> {
  const time = now(),
    d = db(env);
  if (
    !code.enabled ||
    (code.starts_at !== null && code.starts_at > time) ||
    (code.ends_at !== null && code.ends_at <= time) ||
    code.used_count >= code.max_uses
  )
    return {
      reason: "优惠码未启用、尚未生效、已到期或次数用尽",
      error: "renewal_code_unavailable",
    };
  const used = await d.first<{ count: number }>(
    "SELECT COUNT(*) AS count FROM renewal_redemption WHERE code_id=? AND user_id=?",
    [code.id, u.id],
  );
  if (
    (code.bound_user_id !== null && code.bound_user_id !== u.id) ||
    (used?.count ?? 0) >= code.per_user_limit
  )
    return {
      reason: "此优惠码不适用于当前账户，或已达到个人使用次数",
      error: "renewal_code_ineligible",
    };
  if (!u.plan_id || !u.group_id)
    return {
      reason: "请先联系管理员分配套餐，再使用续费优惠码",
      error: "renewal_plan_mismatch",
    };
  if (u.plan_id !== code.plan_id)
    return {
      reason: "优惠码仅适用于指定套餐，不能更换当前套餐",
      error: "renewal_plan_mismatch",
    };
  if (u.expired_at === null)
    return {
      reason: "不限时套餐无需延长有效期",
      error: "renewal_plan_mismatch",
    };
  const plan = await d.first<{ renew: number }>(
    "SELECT renew FROM v2_plan WHERE id=?",
    [u.plan_id],
  );
  if (!plan?.renew)
    return {
      reason: "当前套餐已暂停续费，请联系管理员",
      error: "renewal_plan_mismatch",
    };
  if (u.banned)
    return { reason: "账户已停用", error: "renewal_account_changed" };
  if (Math.max(time, u.expired_at) + code.days * 86400 > time + 3155760000)
    return {
      reason: "续费后的有效期超过上限",
      error: "renewal_account_changed",
    };
  if (
    u.expired_at <= time &&
    (await d.first(
      "SELECT plan_id FROM plan_capacity_usage WHERE plan_id=? AND capacity_limit IS NOT NULL AND active_count>=capacity_limit",
      [u.plan_id],
    ))
  )
    return {
      reason: "套餐名额已满，请联系管理员或稍后重试",
      error: "plan_capacity_exhausted",
    };
  return { reason: null, error: null };
}
function failure(error: unknown): never {
  const errors: Record<string, string> = {
    renewal_code_unavailable: "优惠码未启用、尚未生效、已到期或次数用尽",
    renewal_code_ineligible: "优惠码不适用于当前账户，或已达到个人使用次数",
    renewal_plan_mismatch: "请确认管理员已分配对应的可续费套餐",
    renewal_account_changed: "套餐权益已变化，请重新预览后确认兑换",
    plan_capacity_exhausted: "套餐名额已满，请联系管理员或稍后重试",
  };
  for (const [code, message] of Object.entries(errors))
    if (String(error).includes(code)) throw new ApiError(409, message, code);
  throw error;
}
const usageFields = `r.id,r.code_id,c.code_hint,b.name,r.plan_id,r.plan_name,r.days,r.old_expired_at,
 r.new_expired_at,r.reset_traffic,r.created_at`;
const usageJoin =
  " FROM renewal_redemption r JOIN renewal_code c ON c.id=r.code_id JOIN renewal_batch b ON b.id=c.batch_id";
interface UsageRow {
  id: number;
  code_id: number;
  code_hint: string;
  name: string;
  plan_id: number;
  plan_name: string;
  days: number;
  old_expired_at: number;
  new_expired_at: number;
  reset_traffic: number;
  created_at: number;
}
function usageView<T extends UsageRow>(r: T) {
  return { ...r, reset_traffic: !!r.reset_traffic };
}
async function replay(env: Env, uid: number, requestId: string, hash: string) {
  const row = await db(env).first<UsageRow & { code_hash: string }>(
    `SELECT ${usageFields},c.code_hash ${usageJoin} WHERE r.user_id=? AND r.request_id=?`,
    [uid, requestId],
  );
  if (!row) return null;
  if (row.code_hash !== hash)
    throw new ApiError(
      409,
      "请求编号已用于另一次兑换",
      "renewal_request_conflict",
    );
  const { code_hash: _, ...result } = row;
  return usageView(result);
}

export const renewalRoutes = new Hono<AppEnv>();
renewalRoutes.use("/gift-card/*", async (c, next) => {
  if (c.req.method === "POST") {
    const time = now();
    for (const [identity, limit] of [
      ["user:" + c.get("user").id, 60],
      ["ip:" + (c.req.header("cf-connecting-ip") ?? "local"), 180],
    ] as const) {
      const bucket = await digest("renewal:" + identity);
      const row = await db(c.env).first<{ attempts: number }>(
        `INSERT INTO login_attempts(bucket,attempts,expires_at) VALUES(?,1,?)
       ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END,
       expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING attempts`,
        [bucket, time + 900, time, time],
      );
      if ((row?.attempts ?? 0) > limit)
        throw new ApiError(
          429,
          "兑换尝试过多，请15分钟后重试",
          "renewal_rate_limit",
        );
    }
  }
  await next();
});
renewalRoutes.post("/gift-card/check", async (c) => {
  const input = await body(c, checkInput),
    u = c.get("user"),
    code = await lookup(c.env, await digest(input.code));
  const status = await eligibility(c.env, u, code),
    reset =
      !!code.reset_traffic || (u.expired_at !== null && u.expired_at <= now());
  return c.json({
    data: {
      code_info: {
        name: code.name,
        plan_id: code.plan_id,
        plan_name: code.plan_name,
        days: code.days,
        reset_traffic: !!code.reset_traffic,
        expires_at: code.ends_at,
      },
      reward_preview: {
        expire_days: code.days,
        expired_at:
          u.expired_at === null
            ? null
            : Math.max(now(), u.expired_at) + code.days * 86400,
        reset_package: reset,
      },
      can_redeem: status.reason === null,
      reason: status.reason,
      config_version: u.config_version,
    },
  });
});
renewalRoutes.post("/gift-card/redeem", async (c) => {
  const v = await body(c, redeemInput),
    u = c.get("user"),
    d = db(c.env),
    hash = await digest(v.code);
  const old = await replay(c.env, u.id, v.request_id, hash);
  if (old) return c.json({ data: old });
  const code = await lookup(c.env, hash),
    status = await eligibility(c.env, u, code);
  if (status.reason) {
    const raced = await replay(c.env, u.id, v.request_id, hash);
    if (raced) return c.json({ data: raced });
    throw new ApiError(
      409,
      status.reason,
      status.error ?? "renewal_ineligible",
    );
  }
  try {
    // One INSERT reads current entitlement and code settings. Its triggers consume
    // the use and grant time in the same transaction, including every live check.
    await d.run(
      `WITH live AS (
      SELECT ${userColumns},c.id AS code_id,c.days,c.revision AS code_revision,c.reset_traffic,
       p.name AS plan_name,unixepoch() AS at,
       (c.reset_traffic=1 OR u.expired_at<=unixepoch()) AS reset_usage,
       json_object('plan_id',u.plan_id,'group_id',u.group_id,'transfer_enable',u.transfer_enable,'u',u.u,'d',u.d,
        'expired_at',u.expired_at,'reset_day',u.reset_day,'reset_month',u.reset_month,'next_reset_at',u.next_reset_at,
        'reset_policy',u.reset_policy,'speed_limit',u.speed_limit,'device_limit',u.device_limit,'traffic_epoch',u.traffic_epoch,
        'service_generation',u.service_generation,'config_version',u.config_version) AS before_json
      FROM v2_user u JOIN renewal_code c ON c.code_hash=? JOIN v2_plan p ON p.id=c.plan_id WHERE u.id=?
    ), scheduled AS (
      SELECT live.*,max(at,expired_at)+days*86400 AS new_expiry,
       (expired_at>at AND next_reset_at IS NOT NULL AND reset_day IS NOT NULL AND reset_month IS NOT NULL) AS keep_schedule
      FROM live
    ) INSERT INTO renewal_redemption(code_id,user_id,request_id,expected_version,code_revision,plan_id,plan_name,days,
     reset_traffic,old_expired_at,new_expired_at,before_json,after_json,created_at)
    SELECT code_id,id,?,?,code_revision,plan_id,plan_name,days,reset_usage,expired_at,new_expiry,before_json,
     json_object('expired_at',new_expiry,'u',CASE WHEN reset_usage THEN 0 ELSE u END,'d',CASE WHEN reset_usage THEN 0 ELSE d END,
      'traffic_epoch',traffic_epoch+reset_usage,'service_generation',service_generation+1,'config_version',config_version+1,
      'reset_day',CASE WHEN reset_policy='never' THEN NULL WHEN keep_schedule THEN reset_day ELSE CAST(strftime('%d',at,'unixepoch') AS INTEGER) END,
      'reset_month',CASE WHEN reset_policy='never' THEN NULL WHEN keep_schedule THEN reset_month ELSE CAST(strftime('%m',at,'unixepoch') AS INTEGER) END,
      'next_reset_at',CASE WHEN reset_policy='never' THEN NULL WHEN keep_schedule THEN next_reset_at
       WHEN reset_policy='first_day_month' THEN unixepoch(at,'unixepoch','start of month','+1 month')
       WHEN reset_policy='first_day_year' THEN unixepoch(at,'unixepoch','start of year','+1 year')
       WHEN reset_policy='yearly' THEN unixepoch(at,'unixepoch','+1 year','floor') ELSE unixepoch(at,'unixepoch','+1 month','floor') END),at
    FROM scheduled WHERE TRUE ON CONFLICT(user_id,request_id) DO NOTHING`,
      [hash, u.id, v.request_id, v.config_version],
    );
  } catch (error) {
    const raced = await replay(c.env, u.id, v.request_id, hash);
    if (raced) return c.json({ data: raced });
    failure(error);
  }
  const saved = await replay(c.env, u.id, v.request_id, hash);
  if (!saved)
    throw new ApiError(
      409,
      "账户或优惠码已变化，请重新预览",
      "renewal_account_changed",
    );
  return c.json({ data: saved });
});
renewalRoutes.get("/gift-card/history", async (c) =>
  c.json({
    data: (
      await db(c.env).all<UsageRow>(
        `SELECT ${usageFields} ${usageJoin} WHERE r.user_id=? ORDER BY r.id DESC LIMIT 50 OFFSET ?`,
        [c.get("user").id, page(c)],
      )
    ).map(usageView),
  }),
);
renewalRoutes.get("/gift-card/detail", async (c) => {
  const r = await db(c.env).first<UsageRow>(
    `SELECT ${usageFields} ${usageJoin} WHERE r.user_id=? AND r.id=?`,
    [c.get("user").id, queryId(c)],
  );
  if (!r) throw new ApiError(404, "兑换记录不存在");
  return c.json({ data: usageView(r) });
});
renewalRoutes.get("/gift-card/types", (c) =>
  c.json({
    data: [
      { type: "renewal", name: "已分配套餐续费", requires_assigned_plan: true },
    ],
  }),
);

export const renewalAdminRoutes = new Hono<AppEnv>();
renewalAdminRoutes.post("/gift-card/generate-codes", async (c) => {
  const v = await body(c, generationInput),
    d = db(c.env),
    actor = c.get("user").id,
    requestHash = await digest(JSON.stringify(v));
  const old = await d.first<{ actor_id: number; request_hash: string }>(
    "SELECT actor_id,request_hash FROM renewal_batch WHERE id=?",
    [v.request_id],
  );
  if (old) {
    if (old.actor_id !== actor || old.request_hash !== requestHash)
      throw new ApiError(
        409,
        "生成编号已被其他请求使用",
        "renewal_batch_conflict",
      );
    return c.json(
      { data: { batch_id: v.request_id, replayed: true, codes: [] } },
      201,
    );
  }
  if (!(await d.first("SELECT id FROM v2_plan WHERE id=?", [v.plan_id])))
    throw new ApiError(422, "套餐不存在");
  if (
    v.bound_user_id !== null &&
    !(await d.first("SELECT id FROM v2_user WHERE id=?", [v.bound_user_id]))
  )
    throw new ApiError(422, "绑定用户不存在");
  const owner = crypto.randomUUID();
  const generated = await Promise.all(
    Array.from({ length: v.quantity }, async () => {
      const plain = Array.from(
        crypto.getRandomValues(new Uint8Array(16)),
        (n) => n.toString(16).padStart(2, "0"),
      )
        .join("")
        .toUpperCase();
      return {
        plain: "XB-" + plain.match(/.{4}/g)!.join("-"),
        hash: await digest(plain),
        hint: "XB-••••-" + plain.slice(-4),
      };
    }),
  );
  await d.batch([
    d.statement(
      "INSERT INTO renewal_batch(id,actor_id,request_hash,ingest_owner,name,quantity) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
      [v.request_id, actor, requestHash, owner, v.name, v.quantity],
    ),
    d.statement(
      `INSERT INTO renewal_code(batch_id,code_hash,code_hint,plan_id,days,reset_traffic,max_uses,per_user_limit,bound_user_id,starts_at,ends_at)
      SELECT b.id,json_extract(j.value,'$.hash'),json_extract(j.value,'$.hint'),?,?,?,?,?,?,?,?
      FROM json_each(?) j CROSS JOIN renewal_batch b WHERE b.id=? AND b.ingest_owner=?`,
      [
        v.plan_id,
        v.days,
        Number(v.reset_traffic),
        v.max_uses,
        v.per_user_limit,
        v.bound_user_id,
        v.starts_at,
        v.ends_at,
        JSON.stringify(generated.map(({ hash, hint }) => ({ hash, hint }))),
        v.request_id,
        owner,
      ],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT actor_id,'renewal.generate',id,json_object('quantity',quantity) FROM renewal_batch WHERE id=? AND ingest_owner=?",
      [v.request_id, owner],
    ),
  ]);
  const saved = await d.first<{
    actor_id: number;
    request_hash: string;
    ingest_owner: string;
  }>(
    "SELECT actor_id,request_hash,ingest_owner FROM renewal_batch WHERE id=?",
    [v.request_id],
  );
  if (saved?.actor_id !== actor || saved.request_hash !== requestHash)
    throw new ApiError(
      409,
      "生成编号已被其他请求使用",
      "renewal_batch_conflict",
    );
  if (saved.ingest_owner !== owner)
    return c.json(
      { data: { batch_id: v.request_id, replayed: true, codes: [] } },
      201,
    );
  const ids = await d.all<{ id: number; code_hash: string; code_hint: string }>(
    "SELECT id,code_hash,code_hint FROM renewal_code WHERE batch_id=? ORDER BY id",
    [v.request_id],
  );
  const plaintext = new Map(generated.map((r) => [r.hash, r.plain]));
  return c.json(
    {
      data: {
        batch_id: v.request_id,
        replayed: false,
        codes: ids.map((r) => ({
          id: r.id,
          code: plaintext.get(r.code_hash)!,
          code_hint: r.code_hint,
        })),
      },
    },
    201,
  );
});
renewalAdminRoutes.get("/gift-card/codes", async (c) => {
  const batch = c.req.query("batch_id");
  if (batch) z.uuid().parse(batch);
  const rows = await db(c.env).all<CodeRow>(
    `SELECT ${codeFields} FROM renewal_code c JOIN renewal_batch b ON b.id=c.batch_id JOIN v2_plan p ON p.id=c.plan_id ${batch ? "WHERE c.batch_id=?" : ""} ORDER BY c.id DESC LIMIT 50 OFFSET ?`,
    [...(batch ? [batch] : []), page(c)],
  );
  return c.json({
    data: rows.map(({ code_hash: _, ...r }) => ({
      ...r,
      enabled: !!r.enabled,
      reset_traffic: !!r.reset_traffic,
    })),
  });
});
renewalAdminRoutes.get("/gift-card/batches", async (c) =>
  c.json({
    data: await db(c.env).all(
      `SELECT b.id AS batch_id,b.name,b.actor_id,b.quantity,b.created_at,
 (SELECT COUNT(*) FROM renewal_code c WHERE c.batch_id=b.id AND c.enabled=1) AS enabled_count,
 (SELECT COALESCE(SUM(c.used_count),0) FROM renewal_code c WHERE c.batch_id=b.id) AS used_count
 FROM renewal_batch b ORDER BY b.created_at DESC,b.id DESC LIMIT 50 OFFSET ?`,
      [page(c)],
    ),
  }),
);
renewalAdminRoutes.post("/gift-card/toggle-code", async (c) => {
  const v = await body(
      c,
      z.object({ id, enabled: z.boolean(), revision: safeInt.min(1) }),
    ),
    d = db(c.env);
  const results = await d.batch([
    d.statement(
      "UPDATE renewal_code SET enabled=?,revision=revision+1 WHERE id=? AND revision=? RETURNING id",
      [Number(v.enabled), v.id, v.revision],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) SELECT ?,'renewal.toggle',CAST(id AS TEXT),json_object('enabled',enabled) FROM renewal_code WHERE id=? AND revision=? AND enabled=? AND changes()>0",
      [c.get("user").id, v.id, v.revision + 1, Number(v.enabled)],
    ),
  ]);
  if (!results[0]?.results.length)
    throw new ApiError(
      409,
      "优惠码已变化，请刷新后重试",
      "renewal_code_changed",
    );
  return c.json({ data: true });
});
renewalAdminRoutes.post("/gift-card/disable-batch", async (c) => {
  const v = await body(c, z.object({ batch_id: z.uuid() })),
    d = db(c.env);
  if (!(await d.first("SELECT id FROM renewal_batch WHERE id=?", [v.batch_id])))
    throw new ApiError(404, "批次不存在");
  await d.batch([
    d.statement(
      "UPDATE renewal_code SET enabled=0,revision=revision+1 WHERE batch_id=? AND enabled=1",
      [v.batch_id],
    ),
    audit(c.env, c.get("user").id, "renewal.disable_batch", v.batch_id),
  ]);
  return c.json({ data: true });
});
renewalAdminRoutes.get("/gift-card/usages", async (c) => {
  const codeId =
    c.req.query("code_id") === undefined ? null : queryId(c, "code_id");
  const rows = await db(c.env).all<
    UsageRow & { user_id: number; email: string }
  >(
    `SELECT ${usageFields},r.user_id,u.email ${usageJoin} JOIN v2_user u ON u.id=r.user_id ${codeId ? "WHERE r.code_id=?" : ""} ORDER BY r.id DESC LIMIT 50 OFFSET ?`,
    [...(codeId ? [codeId] : []), page(c)],
  );
  return c.json({ data: rows.map(usageView) });
});
