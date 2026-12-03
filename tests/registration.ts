import type { ApiEnvelope } from "./test-types.ts";
import { required } from "./test-types.ts";
import type { AdminConfig, SiteConfig } from "@xboard/api-client";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { harness, A } from "./harness.ts";
const h = await harness(),
  { run, one } = h;
const P = "/api/v1/passport",
  password = randomBytes(24).toString("hex");
let sequence = 0;
async function request<T = unknown>(path: string, data?: unknown, uid = 0) {
  const response = await h.request(path, uid, data, {
    "cf-connecting-ip": "192.0.2." + ((++sequence % 250) + 1),
  });
  return { response, body: (await response.json()) as ApiEnvelope<T> };
}
async function api<T = unknown>(
  path: string,
  data?: unknown,
  expected = 200,
  uid = 0,
): Promise<T> {
  const { response, body } = await request<T>(path, data, uid);
  assert.equal(response.status, expected, path + ": " + JSON.stringify(body));
  return (response.ok ? body.data : required(body.error)) as T;
}
try {
  assert.equal(
    (await api<AdminConfig>(A + "/config/fetch", undefined, 200, 1))
      .reset_traffic_method,
    "first_day_month",
  );
  let config = {
    site_name: "Registration",
    registration_open: true,
    reset_traffic_method: "monthly",
    email_whitelist_enable: false,
    email_whitelist_suffix: [],
  };
  const save = async (patch: Record<string, unknown>, expected = 200) => {
    const next = { ...config, ...patch };
    const result = await api(A + "/config/save", next, expected, 1);
    if (expected === 200) config = next;
    return result;
  };
  const register = (
    email: string,
    extra: Record<string, unknown> = {},
    expected = 201,
  ) =>
    api<{ code: string }>(
      P + "/auth/register",
      { email, password, ...extra },
      expected,
    );
  const count = async (table: string) =>
    required(await one<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)).n;
  const publicConfig = () => api<SiteConfig>("/api/v1/guest/comm/config");
  await Promise.all([
    api(A + "/config/save", { site_description: "同时编辑的站点说明" }, 200, 1),
    api(A + "/config/save", { site_name: "并发修改名称" }, 200, 1),
  ]);
  const concurrent = await api<AdminConfig>(
    A + "/config/fetch",
    undefined,
    200,
    1,
  );
  assert.equal(concurrent.site_name, "并发修改名称");
  assert.equal(concurrent.site_description, "同时编辑的站点说明");
  for (const incomplete of [
    {},
    { email_whitelist_enable: true },
    { email_whitelist_suffix: ["example.test"] },
    { unknown: true },
  ] as const)
    await api(A + "/config/save", incomplete, 422, 1);
  await save({ site_description: "  浏览器登录说明  " });
  assert.equal((await publicConfig()).site_description, "浏览器登录说明");
  assert.equal(
    (await api<AdminConfig>(A + "/config/fetch", undefined, 200, 1))
      .site_description,
    "浏览器登录说明",
  );
  await save({ site_description: "x".repeat(501) }, 422);
  await save({ site_description: "" });
  assert.equal((await publicConfig()).site_description, "");
  await register("Baseline@Example.test");
  const baseline = await one<{
    id: number;
    email: string;
    remarks: string;
    telegram_id: number | null;
    password: string;
    uuid: string;
    token: string;
    plan_id: number | null;
    group_id: number | null;
    transfer_enable: number;
    u: number;
    d: number;
    expired_at: number | null;
    next_reset_at: number | null;
    reset_day: number | null;
    speed_limit: number;
    device_limit: number;
    banned: number;
    is_admin: number;
    config_version: number;
    traffic_epoch: number;
    created_at: number;
    updated_at: number;
    service_started_at: number | null;
    service_generation: number;
    reset_policy: string;
    reset_month: number | null;
    reset_retry_at: number;
    reset_error_code: string | null;
    archived_at: number | null;
  }>("SELECT * FROM v2_user WHERE email='baseline@example.test'");
  assert.equal(required(baseline).plan_id, null);
  assert.equal(required(baseline).group_id, null);
  assert.equal(required(baseline).transfer_enable, 0);
  assert.equal(await count("account_registration"), 1);
  await register("BASELINE@example.test", {}, 409);
  await save({
    email_whitelist_enable: true,
    email_whitelist_suffix: [" EXAMPLE.TEST ", "example.test"],
  });
  const published = await publicConfig();
  assert.equal("email_verify_required" in published, false);
  assert.deepEqual(published.email_whitelist_suffix, ["example.test"]);
  assert.deepEqual(
    (await api<AdminConfig>(A + "/config/fetch", undefined, 200, 1))
      .email_whitelist_suffix,
    ["example.test"],
  );
  for (const list of [
    [],
    ["*.example.test"],
    ["@example.test"],
    ["https://example.test"],
    ["example.test."],
    ["localhost"],
  ] as const)
    await save({ email_whitelist_suffix: list }, 422);
  for (const email of [
    "deny@evilexample.test",
    "deny@sub.example.test",
    "deny@example.net",
  ] as const) {
    assert.equal(
      (await register(email, {}, 422)).code,
      "registration_email_domain",
    );
  }
  await save({ registration_open: false });
  assert.equal(
    (await register("closed@example.test", {}, 403)).code,
    "registration_closed",
  );
  await save({ registration_open: true });
  console.log(
    "✓ Registration normalizes email/domain policy, rejects malformed or unlisted domains, and enforces live registration closure before account writes",
  );

  const email = "concurrent@example.test";
  const attempts = await Promise.all([
    request(P + "/auth/register", { email, password }),
    request(P + "/auth/register", { email, password }),
  ]);
  assert.deepEqual(attempts.map((r) => r.response.status).sort(), [201, 409]);
  const user = await one<{ id: number }>(
    "SELECT id FROM v2_user WHERE email=?",
    email,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM account_registration WHERE user_id=?",
        required(user).id,
      ),
    ).n,
    1,
  );
  await assert.rejects(
    run("DELETE FROM account_registration WHERE user_id=?", required(user).id),
    /immutable_registration/,
  );
  const raceEmail = "policy-race@example.test";
  await run(
    `CREATE TRIGGER test_registration_policy_race AFTER INSERT ON v2_user WHEN NEW.email='${raceEmail}' BEGIN UPDATE v2_settings SET value='false' WHERE key='registration_open'; END`,
  );
  try {
    assert.equal(
      (await register(raceEmail, {}, 409)).code,
      "registration_policy_changed",
    );
    assert.equal(
      await one<{ id: number }>(
        "SELECT id FROM v2_user WHERE email=?",
        raceEmail,
      ),
      null,
    );
  } finally {
    await run("DROP TRIGGER test_registration_policy_race");
  }
  await save({
    registration_open: true,
    email_whitelist_enable: false,
  });
  assert.deepEqual((await publicConfig()).email_whitelist_suffix, []);
  await register("open@example.net");
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM account_registration WHERE user_id<=6",
      ),
    ).n,
    0,
    "Direct import/admin users must not fabricate public registration events",
  );
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ Mid-transaction policy changes roll back the user and registration event; direct account creation stays separate",
  );
} finally {
  await h.dispose();
}
