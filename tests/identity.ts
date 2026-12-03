import type { SystemStatus } from "@xboard/api-client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, U } from "./harness.ts";

const h = await harness();
try {
  const email = "identity@example.test",
    password = randomUUID();
  await h.api("/api/v1/passport/auth/register", 0, { email, password }, 201);
  const session = await h.api<{ auth_data: string }>(
    "/api/v1/passport/auth/login",
    0,
    {
      email,
      password,
    },
  );
  const account = await h.one<{ id: number; password: string }>(
    "SELECT id,password FROM v2_user WHERE email=?",
    email,
  );
  assert.ok(account);
  assert.match(account.password, /^\$argon2id\$/);
  const nextPassword = randomUUID();
  await h.api(A + "/user/resetPassword", 1, {
    id: account.id,
    password: nextPassword,
  });
  assert.equal(
    (
      await h.request(U + "/info", 0, undefined, {
        authorization: "Bearer " + session.auth_data,
      })
    ).status,
    401,
  );
  await h.api<{ auth_data: string; is_admin: boolean }>(
    "/api/v1/passport/auth/login",
    0,
    { email, password },
    401,
  );
  await h.api<{ auth_data: string; is_admin: boolean }>(
    "/api/v1/passport/auth/login",
    0,
    {
      email,
      password: nextPassword,
    },
  );
  for (const [path, uid, data] of [
    [
      "/api/v1/passport/comm/sendEmailVerify",
      0,
      { email, purpose: "register" },
    ],
    ["/api/v1/passport/auth/forget", 0, { email }],
    [U + "/emailStatus", 2, undefined],
    [U + "/verifyEmail", 2, {}],
  ] as const)
    assert.equal((await h.request(path, uid, data)).status, 404, path);
  for (const table of [
    "email_challenge",
    "email_send_cooldown",
    "mail_outbox",
  ] as const)
    assert.equal(
      await h.one("SELECT name FROM sqlite_schema WHERE name=?", table),
      null,
    );
  const status = await h.api<SystemStatus>(A + "/system/status", 1);
  assert.deepEqual(
    status.jobs.map((job) => job.job),
    ["traffic_reset", "cleanup"],
  );
  console.log(
    "Identity registration, login, administrative password reset, session invalidation and removed mail routes passed.",
  );
} finally {
  await h.dispose();
}
