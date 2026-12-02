import {
  bootstrapAdministrator,
  reservedAdministratorEmail,
} from "./bootstrap-admin";
import { Hono, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { authInput } from "@xboard/contracts";
import type { UserRow } from "@xboard/database";
import { hash_password, verify_password } from "@xboard/wasm/worker";
import type { AppEnv } from "../env";
import {
  ApiError,
  body,
  constantEqual,
  db,
  digest,
  now,
  publicUser,
  userColumns,
  randomToken,
} from "../lib";
import {
  registrationFailure,
  registrationStatement,
  validateRegistration,
} from "./registration";

const COOKIE = "xboard_session";
export const userAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const authorization = c.req.header("authorization");
  const token =
    authorization?.replace(/^Bearer\s+/i, "") ?? getCookie(c, COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token))
    throw new ApiError(401, "请先登录", "unauthenticated");
  const hash = await digest(token);
  const user = await db(c.env).first<UserRow>(
    `SELECT ${userColumns} FROM sessions s JOIN v2_user u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`,
    [hash, now()],
  );
  if (!user || user.banned)
    throw new ApiError(401, "登录已失效", "unauthenticated");
  c.set("user", user);
  c.set("sessionHash", hash);
  await next();
};
export const adminAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user").is_admin) throw new ApiError(403, "需要管理员权限");
  await next();
};

export const authRoutes = new Hono<AppEnv>();
authRoutes.use("*", async (c, next) => {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const bucket = await digest("auth-ip:" + ip);
  const time = now();
  const row = await db(c.env).first<{ attempts: number }>(
    `INSERT INTO login_attempts(bucket,attempts,expires_at) VALUES(?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END,
    expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING attempts`,
    [bucket, time + 900, time, time],
  );
  if ((row?.attempts ?? 0) > 30)
    throw new ApiError(429, "尝试次数过多，请 15 分钟后重试");
  await next();
});

authRoutes.post("/auth/register", async (c) => {
  const input = await body(c, authInput);
  if (reservedAdministratorEmail(c.env) === input.email)
    throw new ApiError(409, "该邮箱不可用于注册", "email_reserved");
  const policy = await validateRegistration(c.env, input.email);
  const d = db(c.env);
  if (await d.first("SELECT id FROM v2_user WHERE email=?", [input.email]))
    throw new ApiError(409, "该邮箱已注册", "email_exists");
  if (new TextEncoder().encode(input.password).length > 128)
    throw new ApiError(422, "密码 UTF-8 长度不能超过 128 字节");
  const hash = hash_password(
    input.password,
    crypto.getRandomValues(new Uint8Array(16)),
  );
  const uuid = crypto.randomUUID();
  try {
    await d.batch([
      d.statement(
        "INSERT INTO v2_user(email,password,uuid,token) VALUES(?,?,?,?)",
        [input.email, hash, uuid, randomToken()],
      ),
      registrationStatement(c.env, uuid, policy),
    ]);
  } catch (e) {
    registrationFailure(e);
  }
  return c.json({ data: true }, 201);
});

authRoutes.post("/auth/login", async (c) => {
  const input = await body(
    c,
    authInput.extend({ password: z.string().min(1).max(128) }),
  );
  const d = db(c.env),
    time = now(),
    bucket = await digest("auth-email:" + input.email);
  const attempt = await d.first<{ attempts: number }>(
    `INSERT INTO login_attempts(bucket,attempts,expires_at) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END, expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING attempts`,
    [bucket, time + 900, time, time],
  );
  if ((attempt?.attempts ?? 0) > 10)
    throw new ApiError(429, "尝试次数过多，请稍后重试");
  await bootstrapAdministrator(c.env, input.email, input.password);
  const user = await d.first<UserRow>(
    `SELECT ${userColumns} FROM v2_user u WHERE email=?`,
    [input.email],
  );
  // Run a real Argon2 check even for unknown accounts to reduce enumeration timing.
  const dummy =
    "$argon2id$v=19$m=19456,t=2,p=1$BwcHBwcHBwcHBwcHBwcHBw$Zrn0c5hNsCdi46w7a3uwc5u68LDHRkDdw55hzBnNDwU";
  const valid = verify_password(input.password, user?.password ?? dummy);
  if (!valid || !user || user.banned)
    throw new ApiError(401, "邮箱或密码错误", "invalid_credentials");
  // Opportunistic legacy upgrade must compare the verified hash to avoid racing password reset.
  if (
    user.password.startsWith("$2") &&
    new TextEncoder().encode(input.password).length >= 12
  ) {
    const nextHash = hash_password(
      input.password,
      crypto.getRandomValues(new Uint8Array(16)),
    );
    const changed = await d.run(
      "UPDATE v2_user SET password=? WHERE id=? AND password=? AND banned=0",
      [nextHash, user.id, user.password],
    );
    if (!changed.meta.changes)
      throw new ApiError(401, "账户状态已变化，请重新登录");
    user.password = nextHash;
  }
  const token = randomToken(),
    hash = await digest(token);
  const login = await d.batch([
    d.statement(
      `INSERT INTO sessions(token_hash,user_id,user_agent,created_at,expires_at)
       SELECT ?,id,?,?,? FROM v2_user WHERE id=? AND password=? AND banned=0`,
      [
        hash,
        (c.req.header("user-agent") ?? "").slice(0, 300),
        time,
        time + 604800,
        user.id,
        user.password,
      ],
    ),
    d.statement("DELETE FROM login_attempts WHERE bucket=?", [bucket]),
    // Bound active sessions while preserving the token just issued, even at equal timestamps.
    d.statement(
      `DELETE FROM sessions WHERE user_id=? AND token_hash<>? AND
       (expires_at<=? OR token_hash NOT IN (SELECT token_hash FROM sessions
        WHERE user_id=? AND token_hash<>? AND expires_at>? ORDER BY created_at DESC,token_hash LIMIT 19))
       AND EXISTS(SELECT 1 FROM sessions WHERE token_hash=?)`,
      [user.id, hash, time, user.id, hash, time, hash],
    ),
  ]);
  if (!login[0]?.meta.changes)
    throw new ApiError(
      401,
      "账户状态已变化，请重新登录",
      "invalid_credentials",
    );
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: c.env.ENVIRONMENT !== "development",
    sameSite: "Lax",
    path: "/",
    maxAge: 604800,
  });
  return c.json({
    data: {
      auth_data: token,
      is_admin: !!user.is_admin,
      user: publicUser(user),
    },
  });
});

export const accountRoutes = new Hono<AppEnv>();
accountRoutes.get("/info", (c) => c.json({ data: publicUser(c.get("user")) }));
accountRoutes.post("/logout", async (c) => {
  await db(c.env).run("DELETE FROM sessions WHERE token_hash=?", [
    c.get("sessionHash"),
  ]);
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ data: true });
});
accountRoutes.post("/changePassword", async (c) => {
  const v = await body(
    c,
    z.object({
      old_password: z.string().max(128),
      new_password: z.string().min(12).max(128),
    }),
  );
  if (!verify_password(v.old_password, c.get("user").password))
    throw new ApiError(422, "原密码错误");
  if (new TextEncoder().encode(v.new_password).length > 128)
    throw new ApiError(422, "密码过长");
  const d = db(c.env);
  const passwordHash = hash_password(
    v.new_password,
    crypto.getRandomValues(new Uint8Array(16)),
  );
  const result = await d.batch([
    d.statement(
      "UPDATE v2_user SET password=?,updated_at=? WHERE id=? AND password=? AND banned=0",
      [passwordHash, now(), c.get("user").id, c.get("user").password],
    ),
    d.statement(
      "DELETE FROM sessions WHERE user_id=? AND EXISTS(SELECT 1 FROM v2_user WHERE id=? AND password=?)",
      [c.get("user").id, c.get("user").id, passwordHash],
    ),
  ]);
  if (!result[0]?.meta.changes)
    throw new ApiError(409, "账户状态已变化，请重新登录");
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ data: true });
});
accountRoutes.get("/getActiveSession", async (c) => {
  const rows = await db(c.env).all<{
    id: string;
    user_agent: string;
    created_at: number;
    expires_at: number;
    current: number;
  }>(
    "SELECT token_hash AS id,user_agent,created_at,expires_at,token_hash=? AS current FROM sessions WHERE user_id=? AND expires_at>? ORDER BY current DESC,created_at DESC,token_hash LIMIT 100",
    [c.get("sessionHash"), c.get("user").id, now()],
  );
  return c.json({
    data: rows.map((row) => ({ ...row, current: !!row.current })),
  });
});
accountRoutes.post("/removeOtherSessions", async (c) => {
  await db(c.env).run(
    "DELETE FROM sessions WHERE user_id=? AND token_hash<>?",
    [c.get("user").id, c.get("sessionHash")],
  );
  return c.json({ data: true });
});
accountRoutes.post("/removeActiveSession", async (c) => {
  const v = await body(c, z.object({ id: z.string().length(64) }));
  await db(c.env).run("DELETE FROM sessions WHERE user_id=? AND token_hash=?", [
    c.get("user").id,
    v.id,
  ]);
  if (constantEqual(v.id, c.get("sessionHash")))
    deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ data: true });
});
accountRoutes.post("/resetSecurity", async (c) => {
  await db(c.env).run(
    "UPDATE v2_user SET token=?,uuid=?,config_version=config_version+1 WHERE id=?",
    [randomToken(), crypto.randomUUID(), c.get("user").id],
  );
  return c.json({ data: true });
});
