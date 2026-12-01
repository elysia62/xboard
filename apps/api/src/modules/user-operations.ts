import { Hono } from "hono";
import { hash_password } from "@xboard/wasm/worker";
import {
  batchCreateUsersInput,
  batchUpdateUsersInput,
  singleUserOperationInput,
  type CreatedUser,
} from "@xboard/contracts";
import type { AppEnv } from "../env";
import { ApiError, body, db, digest, randomToken } from "../lib";
import { adminUserFields, adminUserFilterWhere } from "./user-admin";

export const userOperationsAdminRoutes = new Hono<AppEnv>();
function operationError(error: unknown): never {
  const text = error instanceof Error ? error.message : "";
  if (/user_operation_conflict/.test(text))
    throw new ApiError(409, "请求编号已被其它操作使用", "request_id_conflict");
  if (/user_operation_changed|user_archived/.test(text))
    throw new ApiError(
      409,
      "用户已变更、已归档或属于管理员，请刷新后重试",
      "user_changed",
    );
  if (/UNIQUE constraint failed: v2_user.email/.test(text))
    throw new ApiError(409, "邮箱已存在，整批未创建", "email_exists");
  throw error;
}

userOperationsAdminRoutes.post("/user/batchCreate", async (c) => {
  const value = await body(c, batchCreateUsersInput),
    d = db(c.env),
    actor = c.get("user").id;
  const hash = await digest(JSON.stringify(value)),
    owner = crypto.randomUUID();
  const previous = await d.first<{
    actor_id: number;
    kind: string;
    request_hash: string;
  }>("SELECT actor_id,kind,request_hash FROM admin_user_operation WHERE id=?", [
    value.request_id,
  ]);
  if (
    previous &&
    (previous.actor_id !== actor ||
      previous.kind !== "create" ||
      previous.request_hash !== hash)
  )
    throw new ApiError(409, "请求编号已被其它操作使用", "request_id_conflict");
  const credentials: Array<{
    email: string;
    password: string;
    hash: string;
    uuid: string;
    token: string;
  }> = [];
  // Hash only a bounded batch; generated plaintext exists only during this request.
  if (!previous)
    for (const email of value.emails) {
      const password = randomToken().slice(0, 32);
      credentials.push({
        email,
        password,
        hash: hash_password(
          password,
          crypto.getRandomValues(new Uint8Array(16)),
        ),
        uuid: crypto.randomUUID(),
        token: randomToken(),
      });
    }
  const statements = [
    d.statement(
      "INSERT INTO admin_user_operation(id,actor_id,kind,request_hash,owner,note) VALUES(?,?,'create',?,?,?) ON CONFLICT(id) DO NOTHING",
      [value.request_id, actor, hash, owner, value.note],
    ),
  ];
  for (const user of credentials) {
    statements.push(
      d.statement(
        `INSERT INTO v2_user(email,password,uuid,token,expired_at,reset_policy,reset_traffic_method)
      SELECT ?,?,?,?,0,'never','never' WHERE EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)`,
        [user.email, user.hash, user.uuid, user.token, value.request_id, owner],
      ),
    );
    statements.push(
      d.statement(
        `INSERT INTO admin_user_operation_item(operation_id,user_id,expected_version)
      SELECT ?,u.id,1 FROM v2_user u WHERE u.email=? AND EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)`,
        [value.request_id, user.email, value.request_id, owner],
      ),
    );
  }
  try {
    await d.batch(statements);
  } catch (error) {
    operationError(error);
  }
  const saved = await d.first<{ owner: string }>(
    "SELECT owner FROM admin_user_operation WHERE id=?",
    [value.request_id],
  );
  const first = saved?.owner === owner;
  const users = await d.all<CreatedUser>(
    "SELECT u.id,u.email FROM admin_user_operation_item i JOIN v2_user u ON u.id=i.user_id WHERE i.operation_id=? ORDER BY u.id",
    [value.request_id],
  );
  if (first)
    for (const user of users)
      user.password = credentials.find(
        (entry) => entry.email === user.email,
      )!.password;
  c.header("Cache-Control", "private, no-store");
  return c.json(
    { data: { users, credentials_available: first, replayed: !first } },
    first ? 201 : 200,
  );
});

async function perform(
  c: Parameters<typeof body>[0],
  value: {
    request_id: string;
    note: string;
    users: Array<{ id: number; config_version: number }>;
  },
  kind: "ban" | "unban" | "archive" | "reset_subscription",
) {
  const d = db(c.env),
    actor = c.get("user").id,
    owner = crypto.randomUUID(),
    hash = await digest(JSON.stringify({ kind, ...value }));
  const statements = [
    d.statement(
      "INSERT INTO admin_user_operation(id,actor_id,kind,request_hash,owner,note) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
      [value.request_id, actor, kind, hash, owner, value.note],
    ),
  ];
  for (const user of value.users) {
    statements.push(
      d.statement(
        "INSERT INTO admin_user_operation_item(operation_id,user_id,expected_version) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)",
        [
          value.request_id,
          user.id,
          user.config_version,
          value.request_id,
          owner,
        ],
      ),
    );
    if (kind === "archive" || kind === "reset_subscription")
      statements.push(
        d.statement(
          "UPDATE v2_user SET token=?,uuid=? WHERE id=? AND EXISTS(SELECT 1 FROM admin_user_operation WHERE id=? AND owner=?)",
          [
            randomToken(),
            crypto.randomUUID(),
            user.id,
            value.request_id,
            owner,
          ],
        ),
      );
  }
  try {
    await d.batch(statements);
  } catch (error) {
    operationError(error);
  }
  const saved = await d.first<{ owner: string }>(
    "SELECT owner FROM admin_user_operation WHERE id=?",
    [value.request_id],
  );
  return c.json({
    data: {
      user_ids: value.users.map((user) => user.id),
      replayed: saved?.owner !== owner,
    },
  });
}
userOperationsAdminRoutes.post("/user/batchUpdate", async (c) => {
  const value = await body(c, batchUpdateUsersInput);
  return perform(
    c,
    { request_id: value.request_id, note: value.note, users: value.users },
    value.banned ? "ban" : "unban",
  );
});
for (const [path, kind] of [
  ["/user/archive", "archive"],
  ["/user/resetSubscription", "reset_subscription"],
] as const) {
  userOperationsAdminRoutes.post(path, async (c) => {
    const value = await body(c, singleUserOperationInput);
    return perform(
      c,
      {
        request_id: value.request_id,
        note: value.note,
        users: [{ id: value.id, config_version: value.config_version }],
      },
      kind,
    );
  });
}

/** Every field is quoted; text that spreadsheets may execute is prefixed with an apostrophe. */
function csv(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
userOperationsAdminRoutes.get("/user/export", async (c) => {
  const after = Number(c.req.query("after_id") ?? 0);
  if (!Number.isSafeInteger(after) || after < 0)
    throw new ApiError(422, "after_id 必须是非负整数");
  const serialized = c.req.query("filters") ?? "[]";
  if (serialized.length > 8192) throw new ApiError(422, "筛选条件过长");
  const { where, bindings } = adminUserFilterWhere(
    (c.req.query("search") ?? "").slice(0, 100),
    serialized,
  );
  const rows = await db(c.env).all<Record<string, string | number | null>>(
    `SELECT ${adminUserFields} ${where} AND u.id>? ORDER BY u.id LIMIT 1001`,
    [...bindings, after],
  );
  const more = rows.length > 1000;
  if (more) rows.pop();
  const fields = [
    "id",
    "email",
    "plan_id",
    "group_id",
    "u",
    "d",
    "transfer_enable",
    "expired_at",
    "banned",
    "archived_at",
    "created_at",
  ];
  c.header("Content-Type", "text/csv; charset=utf-8");
  c.header("Content-Disposition", 'attachment; filename="users.csv"');
  c.header("Cache-Control", "private, no-store");
  c.header("X-Next-User-Id", more ? String(rows.at(-1)?.["id"]) : "");
  return c.body(
    "\ufeff" +
      [
        fields.map(csv).join(","),
        ...rows.map((row) => fields.map((field) => csv(row[field])).join(",")),
      ].join("\r\n") +
      "\r\n",
  );
});

function day(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new ApiError(422, "日期必须采用 YYYY-MM-DD（UTC）");
  const time = Date.parse(value + "T00:00:00Z") / 1000;
  if (
    !Number.isSafeInteger(time) ||
    time < 0 ||
    new Date(time * 1000).toISOString().slice(0, 10) !== value
  )
    throw new ApiError(422, "日期无效");
  return time;
}
userOperationsAdminRoutes.get("/stat/ranking", async (c) => {
  const today = Math.floor(Date.now() / 86400000) * 86400,
    end = day(c.req.query("end"), today),
    start = day(c.req.query("start"), end - 29 * 86400);
  if (end < start || end - start > 365 * 86400)
    throw new ApiError(422, "统计区间必须为 1–366 天");
  const kind = c.req.query("kind") ?? "user",
    page = Number(c.req.query("page") ?? 1);
  if (
    !["user", "node"].includes(kind) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 10000
  )
    throw new ApiError(422, "统计类型或页码无效");
  const d = db(c.env),
    user = kind === "user";
  const [rows, days] = await Promise.all([
    d.all<Record<string, string | number>>(
      `SELECT t.${user ? "user_id" : "node_id"} AS id,${user ? "u.email" : "s.name"} AS name,SUM(t.u) AS u,SUM(t.d) AS d,SUM(t.raw_u) AS raw_u,SUM(t.raw_d) AS raw_d,SUM(t.raw_u+t.raw_d) AS raw_total,SUM(t.u+t.d) AS total
      FROM user_traffic_daily t JOIN ${user ? "v2_user u ON u.id=t.user_id" : "v2_server s ON s.id=t.node_id"}
      WHERE t.day>=? AND t.day<? GROUP BY t.${user ? "user_id" : "node_id"} ORDER BY total DESC,id ASC LIMIT 50 OFFSET ?`,
      [start, end + 86400, (page - 1) * 50],
    ),
    d.all<Record<string, number>>(
      "SELECT day,SUM(u) AS u,SUM(d) AS d FROM user_traffic_daily WHERE day>=? AND day<? GROUP BY day ORDER BY day",
      [start, end + 86400],
    ),
  ]);
  if (
    [...rows, ...days].some((row) =>
      Object.values(row).some(
        (value) => typeof value === "number" && !Number.isSafeInteger(value),
      ),
    )
  )
    throw new ApiError(422, "区间累计量超过可安全表示的整数，请缩小日期范围");
  return c.json({
    data: {
      kind,
      start: new Date(start * 1000).toISOString().slice(0, 10),
      end: new Date(end * 1000).toISOString().slice(0, 10),
      page,
      rows,
      days,
    },
  });
});
