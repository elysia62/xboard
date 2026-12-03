import { required } from "./test-types.ts";
import type { SqlValue, SqlRow, ApiEnvelope } from "./test-types.ts";
import type {
  AdminUserDetail,
  RenewalCodeBatch,
  RenewalPreview,
  RenewalBatchSummary,
} from "@xboard/api-client";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";
import {
  initSync,
  hash_password,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const password = randomBytes(24).toString("base64url");
const passwordHash = hash_password(password, randomBytes(16));
const temporary = await mkdtemp(join(tmpdir(), "xboard-user-admin-"));
const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
const files = (await readdir(build)).filter((n) => /\.(js|mjs|wasm)$/.test(n));
const entry = files.find((n) => /^index\.(?:m?js)$/.test(n));
assert.ok(entry, "Run bun run check:bundle first");
const tokens = Array.from({ length: 12 }, () =>
  randomBytes(32).toString("hex"),
);
const nodeToken = randomBytes(32).toString("hex");
const digest = (v: string) => createHash("sha256").update(v).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const U = "/api/v1/user",
  A = "/api/v2/admin";
const mf = new Miniflare({
  modulesRoot: build,
  modules: files
    .map((n) => ({
      type: n.endsWith(".wasm")
        ? ("CompiledWasm" as const)
        : ("ESModule" as const),
      path: join(build, n),
    }))
    .sort(
      (a, b) =>
        +(b.path === join(build, entry)) - +(a.path === join(build, entry)),
    ),
  compatibilityDate: "2026-11-17",
  d1Databases: ["DB"],
  kvNamespaces: ["CACHE"],
  d1Persist: temporary,
  bindings: {
    ENVIRONMENT: "development",
    NODE_TOKEN: nodeToken,
  },
  outboundService: () => {
    throw new Error("User-admin tests prohibit external requests");
  },
});
async function request(
  path: string,
  uid = 2,
  data?: unknown,
  extra: Record<string, string> = {},
) {
  return mf.dispatchFetch("https://api.test" + path, {
    method: data === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      ...(uid ? { authorization: "Bearer " + tokens[uid - 1] } : {}),
      ...extra,
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
async function api<T = unknown>(
  path: string,
  uid = 2,
  data?: unknown,
  expected = 200,
  extra: Record<string, string> = {},
): Promise<T> {
  const response = await request(path, uid, data, extra);
  const body = (await response.json()) as ApiEnvelope<T>;
  assert.equal(response.status, expected, path + ": " + JSON.stringify(body));
  if (!response.ok) {
    assert.ok(body.error);
    assert.equal(body.error.request_id, response.headers.get("x-request-id"));
    assert.equal(typeof body.error.code, "string");
  }
  return body.data;
}
try {
  const d = await mf.getD1Database("DB");
  const run = (sql: string, ...args: SqlValue[]) =>
    d
      .prepare(sql)
      .bind(...args)
      .run();
  const one = <T = SqlRow>(sql: string, ...args: SqlValue[]) =>
    d
      .prepare(sql)
      .bind(...args)
      .first<T>();
  await installSchema(d);
  await seedSite(d);
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Assigned'),(2,'Custom')",
  );
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable,renew,reset_policy) VALUES(1,'Assigned plan',1,1000000,1,'monthly'),(2,'Limited',1,1000000,1,'yearly')",
  );
  for (let uid = 1; uid <= tokens.length; uid++) {
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,is_admin) VALUES(?,?,?,?,?,?)",
      uid,
      `redeem${uid}@example.test`,
      passwordHash,
      randomUUID(),
      randomBytes(32).toString("hex"),
      +(uid === 1),
    );
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+3600)",
      digest(required(tokens[uid - 1])),
      uid,
    );
  }
  const grant = async (uid: number, extra: Record<string, unknown> = {}) => {
    const u = await api<AdminUserDetail>(A + "/user/detail?id=" + uid, 1);
    await api(A + "/user/update", 1, {
      id: uid,
      config_version: u.config_version,
      request_id: randomUUID(),
      note: "Administrator assigned entitlement",
      plan_id: 1,
      group_id: 2,
      transfer_enable: 2000000,
      expired_at: now() + 86400 * 5,
      speed_limit: 321,
      device_limit: 4,
      reset_traffic_method: "monthly",
      reset_usage: true,
      ...extra,
    });
    return one<{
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
    }>("SELECT * FROM v2_user WHERE id=?", uid);
  };
  const generate = async (extra: Record<string, unknown> = {}) =>
    api<RenewalCodeBatch>(
      A + "/gift-card/generate-codes",
      1,
      {
        request_id: randomUUID(),
        name: "Renewal fixture",
        plan_id: 1,
        days: 30,
        quantity: 1,
        max_uses: 1,
        per_user_limit: 1,
        bound_user_id: null,
        starts_at: null,
        ends_at: null,
        reset_traffic: false,
        ...extra,
      },
      201,
    );
  const check = (uid: number, code: string) =>
    api<RenewalPreview>(U + "/gift-card/check", uid, { code });
  const redeem = async (
    uid: number,
    code: string,
    extra: Record<string, unknown> = {},
    expected = 200,
  ) =>
    api<import("@xboard/api-client").RenewalRedemption>(
      U + "/gift-card/redeem",
      uid,
      {
        code,
        request_id: randomUUID(),
        config_version: required(
          await one<{ config_version: number }>(
            "SELECT config_version FROM v2_user WHERE id=?",
            uid,
          ),
        ).config_version,
        ...extra,
      },
      expected,
    );
  const user = (uid: number) =>
    one<{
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
    }>("SELECT * FROM v2_user WHERE id=?", uid);
  await api(A + "/gift-card/codes", 2, undefined, 403);
  await api(A + "/plan/save", 1, {
    name: "Assignment template",
    group_id: 1,
    transfer_enable: 100000,
  });

  const payload = {
    request_id: randomUUID(),
    name: "Twenty slots",
    plan_id: 1,
    days: 30,
    quantity: 3,
    max_uses: 20,
    per_user_limit: 2,
    bound_user_id: null,
    starts_at: null,
    ends_at: null,
    reset_traffic: false,
  };
  const batches = await Promise.all(
    Array.from({ length: 8 }, () =>
      api<RenewalCodeBatch>(A + "/gift-card/generate-codes", 1, payload, 201),
    ),
  );
  const initial = batches.find((b) => !b.replayed);
  assert.ok(initial);
  assert.equal(batches.filter((b) => !b.replayed).length, 1);
  assert.equal(initial.codes.length, 3);
  assert.equal(
    required(await one<{ n: number }>("SELECT COUNT(*) n FROM renewal_code")).n,
    3,
  );
  await api<RenewalCodeBatch>(
    A + "/gift-card/generate-codes",
    1,
    { ...payload, days: 31 },
    409,
  );
  const stored = await one<{
    id: number;
    batch_id: string;
    code_hash: string;
    code_hint: string;
    plan_id: number;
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
  }>("SELECT * FROM renewal_code WHERE id=?", required(initial.codes[0]).id);
  assert.equal(
    required(stored).code_hash,
    digest(
      required(
        required(initial.codes[0]).code.replace(/^XB-/, "").replaceAll("-", ""),
      ),
    ),
  );
  assert.ok(
    !JSON.stringify(await api(A + "/gift-card/codes", 1)).includes(
      required(stored).code_hash,
    ),
  );
  assert.ok(
    !JSON.stringify(await api(A + "/audit/fetch", 1)).includes(
      required(initial.codes[0]).code,
    ),
  );
  assert.equal(
    required((await api<RenewalBatchSummary[]>(A + "/gift-card/batches", 1))[0])
      .quantity,
    3,
  );
  let c = required(initial.codes[0]).code;
  assert.equal((await check(2, c)).can_redeem, false);
  await redeem(2, c, {}, 409);
  assert.equal(
    required(
      await one<{ used_count: number }>(
        "SELECT used_count FROM renewal_code WHERE id=?",
        required(stored).id,
      ),
    ).used_count,
    0,
  );
  let before = await grant(2);
  await run("UPDATE v2_user SET u=123,d=456 WHERE id=2");
  before = await user(2);
  const preview = await check(2, c);
  assert.equal(preview.can_redeem, true);
  assert.equal(preview.reward_preview.reset_package, false);
  const requestId = randomUUID();
  const uses = await Promise.all(
    Array.from({ length: 12 }, () =>
      redeem(2, c, {
        request_id: requestId,
        config_version: preview.config_version,
      }),
    ),
  );
  assert.equal(new Set(uses.map((r) => r.id)).size, 1);
  let after = await user(2);
  assert.equal(
    required(after).expired_at,
    required(required(before).expired_at) + 30 * 86400,
  );
  assert.equal(required(after).u, 123);
  assert.equal(required(after).d, 456);
  for (const field of [
    "group_id",
    "transfer_enable",
    "speed_limit",
    "device_limit",
    "next_reset_at",
    "reset_day",
    "reset_month",
  ] as const)
    assert.equal(
      required(required(after)[field]),
      required(required(before)[field]),
    );
  assert.equal(Object.hasOwn(required(after), "service_value"), false);
  assert.equal(
    required(after).service_generation,
    required(before).service_generation + 1,
  );
  assert.equal(
    required(
      await one<{ used_count: number }>(
        "SELECT used_count FROM renewal_code WHERE id=?",
        required(stored).id,
      ),
    ).used_count,
    1,
  );
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('v2_order','wallet_ledger')",
      ),
    ).n,
    0,
  );
  await redeem(
    2,
    required(initial.codes[1]).code,
    { request_id: requestId },
    409,
  );
  await api<import("@xboard/api-client").RenewalRedemption>(
    U + "/gift-card/detail?id=" + required(uses[0]).id,
    3,
    undefined,
    404,
  );
  assert.equal(
    required(
      (
        await api<import("@xboard/api-client").RenewalRedemption[]>(
          U + "/gift-card/history",
          2,
        )
      )[0],
    ).id,
    required(uses[0]).id,
  );
  console.log(
    "✓ Hashed random codes are returned once; generation and redemption concurrency are idempotent, histories private and custom assigned limits preserved without orders or wallets",
  );

  const resetBatch = await generate({ reset_traffic: true });
  c = required(resetBatch.codes[0]).code;
  before = await user(2);
  await redeem(2, c);
  after = await user(2);
  assert.equal(required(after).u + required(after).d, 0);
  assert.equal(
    required(after).traffic_epoch,
    required(before).traffic_epoch + 1,
  );
  assert.equal(required(after).next_reset_at, required(before).next_reset_at);
  await grant(3, { expired_at: now() - 86400 });
  await run("UPDATE v2_user SET u=999,d=1000 WHERE id=3");
  c = required((await generate()).codes[0]).code;
  const expired = await check(3, c);
  assert.equal(expired.reward_preview.reset_package, true);
  const time = now();
  const renewed = await redeem(3, c);
  after = await user(3);
  assert.ok(
    required(required(after).expired_at) >= time + 30 * 86400 &&
      required(required(after).expired_at) <= now() + 30 * 86400,
  );
  assert.equal(renewed.reset_traffic, true);
  assert.equal(required(after).u + required(after).d, 0);
  assert.ok(required(required(after).next_reset_at) > time);
  await grant(4, { expired_at: null, reset_traffic_method: "never" });
  c = required((await generate()).codes[0]).code;
  await redeem(4, c, {}, 409);
  await grant(5, { plan_id: 2 });
  await redeem(5, c, {}, 409);
  console.log(
    "✓ Active explicit traffic reset preserves billing anchors; expired services restart from now with cleared usage; perpetual and wrong-plan codes are rejected",
  );

  await grant(6);
  await grant(7);
  const last = await generate();
  const contenders = await Promise.all(
    [6, 7].map((uid) =>
      request(U + "/gift-card/redeem", uid, {
        code: required(last.codes[0]).code,
        config_version: 2,
        request_id: randomUUID(),
      }),
    ),
  );
  assert.deepEqual(contenders.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    required(
      await one<{ used_count: number }>(
        "SELECT used_count FROM renewal_code WHERE id=?",
        required(last.codes[0]).id,
      ),
    ).used_count,
    1,
  );
  const personal = await generate({ max_uses: 5, per_user_limit: 1 });
  await redeem(6, required(personal.codes[0]).code);
  await redeem(6, required(personal.codes[0]).code, {}, 409);
  const bound = await generate({ bound_user_id: 7 });
  assert.equal(
    (await check(6, required(bound.codes[0]).code)).can_redeem,
    false,
  );
  await redeem(6, required(bound.codes[0]).code, {}, 409);
  await redeem(7, required(bound.codes[0]).code);
  for (const v of [
    { starts_at: now() + 1000 },
    { ends_at: now() - 1 },
  ] as const) {
    const b = await generate(v);
    await redeem(6, required(b.codes[0]).code, {}, 409);
  }
  const disabled = await generate();
  await api(A + "/gift-card/toggle-code", 1, {
    id: required(disabled.codes[0]).id,
    enabled: false,
    revision: 1,
  });
  await api(
    A + "/gift-card/toggle-code",
    1,
    { id: required(disabled.codes[0]).id, enabled: true, revision: 1 },
    409,
  );
  await redeem(6, required(disabled.codes[0]).code, {}, 409);
  const beforeDisable = await one<{ used_count: number }>(
    "SELECT used_count FROM renewal_code WHERE id=?",
    required(stored).id,
  );
  await api(A + "/gift-card/disable-batch", 1, { batch_id: initial.batch_id });
  await api(A + "/gift-card/disable-batch", 1, { batch_id: initial.batch_id });
  assert.equal(
    required(
      await one<{ used_count: number }>(
        "SELECT used_count FROM renewal_code WHERE id=?",
        required(stored).id,
      ),
    ).used_count,
    required(beforeDisable).used_count,
  );
  assert.equal(
    (
      await redeem(2, required(initial.codes[0]).code, {
        request_id: requestId,
      })
    ).id,
    required(uses[0]).id,
  );
  console.log(
    "✓ Shared last use, individual limits, account binding, validity windows, revision-checked toggles and whole-batch revocation are enforced atomically",
  );

  await grant(8, { plan_id: 2, expired_at: now() - 10 });
  await run("UPDATE v2_plan SET capacity_limit=1 WHERE id=2");
  const limited = await generate({ plan_id: 2 });
  await redeem(8, required(limited.codes[0]).code, {}, 409);
  assert.equal(
    required(
      await one<{ used_count: number }>(
        "SELECT used_count FROM renewal_code WHERE id=?",
        required(limited.codes[0]).id,
      ),
    ).used_count,
    0,
  );
  await run("UPDATE v2_user SET expired_at=unixepoch()-1 WHERE id=5");
  await redeem(8, required(limited.codes[0]).code);
  const stale = await generate();
  const q = await check(6, required(stale.codes[0]).code);
  await grant(6);
  await redeem(
    6,
    required(stale.codes[0]).code,
    { config_version: q.config_version },
    409,
  );
  assert.equal(
    required(
      await one<{ used_count: number }>(
        "SELECT used_count FROM renewal_code WHERE id=?",
        required(stale.codes[0]).id,
      ),
    ).used_count,
    0,
  );
  await run("UPDATE v2_plan SET renew=0 WHERE id=1");
  await redeem(6, required(stale.codes[0]).code, {}, 409);
  await run("UPDATE v2_plan SET renew=1 WHERE id=1");
  await run(
    `CREATE TRIGGER test_renewal_fail AFTER INSERT ON renewal_redemption WHEN NEW.user_id=6 BEGIN SELECT RAISE(ABORT,'simulated_write_failure'); END;`,
  );
  const failed = await request(U + "/gift-card/redeem", 6, {
    code: required(stale.codes[0]).code,
    config_version: required(await user(6)).config_version,
    request_id: randomUUID(),
  });
  assert.equal(failed.status, 422);
  assert.equal(
    required(
      await one<{ used_count: number }>(
        "SELECT used_count FROM renewal_code WHERE id=?",
        required(stale.codes[0]).id,
      ),
    ).used_count,
    0,
  );
  await run("DROP TRIGGER test_renewal_fail");
  await redeem(6, required(stale.codes[0]).code);
  await assert.rejects(
    run("DELETE FROM renewal_redemption WHERE id=?", required(uses[0]).id),
    /immutable_renewal_record/,
  );
  console.log(
    "✓ Renewal shares plan capacity with administrator grants, rejects stale previews and pending accounts, and rolls back code use on failed entitlement writes",
  );

  for (let i = 0; i < 4; i++) {
    const original = await grant(10),
      b = await generate();
    const results = await Promise.all([
      request(U + "/gift-card/redeem", 10, {
        code: required(b.codes[0]).code,
        request_id: randomUUID(),
        config_version: required(original).config_version,
      }),
      request(A + "/gift-card/toggle-code", 1, {
        id: required(b.codes[0]).id,
        enabled: false,
        revision: 1,
      }),
    ]);
    assert.equal(results[1].status, 200);
    assert.ok([200, 409].includes(results[0].status));
    const used = results[0].status === 200 ? 1 : 0;
    assert.equal(
      required(
        await one<{ used_count: number }>(
          "SELECT used_count FROM renewal_code WHERE id=?",
          required(b.codes[0]).id,
        ),
      ).used_count,
      used,
    );
    assert.equal(
      required(await user(10)).expired_at,
      required(required(original).expired_at) + used * 30 * 86400,
    );
    assert.equal(
      required(
        await one<{ enabled: number }>(
          "SELECT enabled FROM renewal_code WHERE id=?",
          required(b.codes[0]).id,
        ),
      ).enabled,
      0,
    );
  }
  for (let i = 0; i < 4; i++) {
    const original = await grant(11),
      b = await generate();
    const updatedExpiry = now() + 86400 * 60;
    const results = await Promise.all([
      request(U + "/gift-card/redeem", 11, {
        code: required(b.codes[0]).code,
        request_id: randomUUID(),
        config_version: required(original).config_version,
      }),
      request(A + "/user/update", 1, {
        id: 11,
        config_version: required(original).config_version,
        request_id: randomUUID(),
        note: "Concurrent administrator reassignment",
        plan_id: 1,
        group_id: 1,
        transfer_enable: 3000000,
        expired_at: updatedExpiry,
        speed_limit: 999,
        device_limit: 8,
        reset_traffic_method: "yearly",
        reset_usage: false,
      }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const used = results[0].status === 200 ? 1 : 0;
    assert.equal(
      required(
        await one<{ used_count: number }>(
          "SELECT used_count FROM renewal_code WHERE id=?",
          required(b.codes[0]).id,
        ),
      ).used_count,
      used,
    );
    const final = await user(11);
    assert.equal(
      required(final).config_version,
      required(original).config_version + 1,
    );
    assert.equal(
      required(final).expired_at,
      used
        ? required(required(original).expired_at) + 30 * 86400
        : updatedExpiry,
    );
    assert.equal(
      required(final).transfer_enable,
      used ? required(original).transfer_enable : 3000000,
    );
  }
  console.log(
    "✓ Simultaneous revocation/redemption and administrator-grant/redemption races serialize without partial use, overwritten grants or double extension",
  );

  assert.deepEqual(
    (await d.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log("✓ Renewal invariants and all foreign keys remain valid");
} finally {
  await mf.dispose();
  await rm(temporary, { recursive: true, force: true });
}
