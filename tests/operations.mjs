import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { statements } from "./sql.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(join(tmpdir(), "xboard-operations-"));
let mf;
const gates = new Map();
function gate(name) {
  let open, arrive;
  const released = new Promise((resolve) => {
    open = resolve;
  });
  const arrived = new Promise((resolve) => {
    arrive = resolve;
  });
  gates.set(name, { released, arrive, open });
  return { open, arrived };
}
try {
  const config = join(temporary, "wrangler.json"),
    build = join(temporary, "worker");
  await writeFile(
    config,
    JSON.stringify({
      name: "xboard-operations-test",
      main: resolve(root, "tests/operations-worker.ts"),
      compatibility_date: "2026-11-17",
    }),
  );
  const bundled = spawnSync(
    "bun",
    [
      "x",
      "wrangler",
      "deploy",
      "--dry-run",
      "--config",
      config,
      "--outdir",
      build,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(bundled.status, 0, bundled.stdout + bundled.stderr);
  const files = (await readdir(build)).filter((v) =>
      /\.(?:js|mjs|wasm)$/.test(v),
    ),
    entry = files.find((v) => /^operations-worker\.(?:js|mjs)$/.test(v));
  assert.ok(entry);
  mf = new Miniflare({
    modulesRoot: build,
    modules: [
      { type: "ESModule", path: join(build, entry) },
      ...files
        .filter((v) => v !== entry)
        .map((v) => ({
          type: v.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
          path: join(build, v),
        })),
    ],
    compatibilityDate: "2026-11-17",
    d1Databases: ["DB"],
    kvNamespaces: ["CACHE"],
    bindings: {
      ENVIRONMENT: "development",
      APP_URL: "https://panel.test",
      API_URL: "https://api.test",
      ALLOWED_ORIGINS: "https://panel.test,https://admin.test",
    },
    outboundService: async (request) => {
      const url = new URL(request.url);
      assert.equal(
        url.origin,
        "https://operations.fixture.test",
        "External provider calls are forbidden in operations tests",
      );
      const waiting = gates.get(url.pathname.slice(1));
      assert.ok(waiting);
      waiting.arrive();
      await waiting.released;
      return new Response("released");
    },
  });
  const db = await mf.getD1Database("DB"),
    worker = await mf.getWorker();
  for (const name of (
    await readdir(resolve(root, "packages/database/migrations"))
  )
    .filter((v) => v.endsWith(".sql"))
    .sort()) {
    await db.batch(
      statements(
        await readFile(
          resolve(root, "packages/database/migrations", name),
          "utf8",
        ),
      ).map((sql) => db.prepare(sql)),
    );
  }
  const run = (sql, ...values) =>
    db
      .prepare(sql)
      .bind(...values)
      .run();
  const one = (sql, ...values) =>
    db
      .prepare(sql)
      .bind(...values)
      .first();
  const adminToken = "a".repeat(64),
    userToken = "b".repeat(64);
  await run(
    "INSERT INTO v2_user(id,email,password,uuid,token,is_admin) VALUES(1,'admin@example.test','unused','admin-uuid','admin-token',1),(2,'user@example.test','unused','user-uuid','user-token',0)",
  );
  for (const [id, token] of [
    [1, adminToken],
    [2, userToken],
  ])
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+86400)",
      createHash("sha256").update(token).digest("hex"),
      id,
    );
  async function request(path, body, token = adminToken) {
    const response = await worker.fetch("https://api.test" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, value: await response.json() };
  }
  async function api(path, body, token = adminToken) {
    const r = await request(path, body, token);
    assert.equal(r.status, 200, JSON.stringify(r));
    return r.value.data;
  }
  const initial = await api("/api/v2/admin/system/status");
  assert.equal(initial.jobs.length, 3);
  assert.ok(initial.jobs.every((v) => v.status === "never" && !v.running));
  assert.equal(
    (await request("/api/v2/admin/system/status", undefined, "")).status,
    401,
  );
  assert.equal(
    (
      await request(
        "/api/v2/admin/system/jobs/run",
        { job: "cleanup" },
        userToken,
      )
    ).status,
    403,
  );
  assert.equal(
    (await request("/api/v2/admin/system/jobs/run", { job: "arbitrary_code" }))
      .status,
    422,
  );
  assert.equal((await one("SELECT COUNT(*) AS n FROM job_state")).n, 0);
  console.log(
    "✓ Admin-only status/recovery routes, three idle tasks and strict task allowlist",
  );

  await run("INSERT INTO v2_server_group(id,name) VALUES(1,'ops')");
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable) VALUES(1,'ops',1,100000)",
  );
  await run(
    "INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(1,'ops','vmess','node.test',443,443,'[1]')",
  );
  await run(
    "INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at) VALUES(1,'keep-report','hash',1)",
  );
  await run(
    "INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at) VALUES(1,'keep-report',2,1,2,1,2,1)",
  );
  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<1050) INSERT INTO login_attempts(bucket,attempts,expires_at) SELECT 'expired-'||x,1,1 FROM n",
  );
  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<220) INSERT INTO sessions(token_hash,user_id,created_at,expires_at) SELECT 'expired-'||x,2,0,1 FROM n",
  );
  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<220) INSERT INTO online_device(node_id,user_id,ip,seen_at) SELECT 1,2,'ip-'||x,1 FROM n",
  );
  const bounded = await api("/api/v2/admin/system/status");
  assert.deepEqual(bounded.backlog.expired_login_attempts, {
    count: 1000,
    capped: true,
  });
  const cleanup = await api("/api/v2/admin/system/jobs/run", {
    job: "cleanup",
  });
  assert.equal(cleanup.status, "succeeded");
  assert.equal(cleanup.counts.sessions_deleted, 200);
  assert.equal(cleanup.counts.login_attempts_deleted, 200);
  assert.equal(cleanup.counts.online_devices_deleted, 200);
  assert.equal(cleanup.counts.traffic_events_deleted, 1);
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM sessions WHERE expires_at=1")).n,
    20,
  );
  assert.equal((await one("SELECT COUNT(*) AS n FROM online_device")).n, 20);
  assert.equal((await one("SELECT COUNT(*) AS n FROM traffic_batch")).n, 1);
  assert.equal((await one("SELECT COUNT(*) AS n FROM traffic_event")).n, 0);
  assert.deepEqual(await one("SELECT u,d FROM user_traffic_daily"), {
    u: 1,
    d: 2,
  });
  const cooldown = await api("/api/v2/admin/system/jobs/run", {
    job: "cleanup",
  });
  assert.equal(cooldown.status, "skipped");
  assert.equal(cooldown.error_code, "job_cooldown");
  console.log(
    "✓ Bounded cleanup batches, capped backlog counts, manual cooldown, daily totals and report identities retained",
  );

  async function record(job, mode, key) {
    const r = await request("/__operations/record", { job, mode, key });
    assert.equal(r.status, 200);
    return r.value;
  }
  const firstGate = gate("first");
  const active = record("mail", "hold", "first");
  await firstGate.arrived;
  const owner = (
    await one("SELECT lease_owner FROM job_state WHERE job='mail'")
  ).lease_owner;
  const competitors = await Promise.all(
    Array.from({ length: 5 }, () => record("mail", "success")),
  );
  assert.ok(
    competitors.every(
      (v) => v.status === "skipped" && v.error_code === "job_busy",
    ),
  );
  assert.equal(
    (await one("SELECT total_runs FROM job_state WHERE job='mail'")).total_runs,
    1,
  );
  await run("UPDATE job_state SET lease_until=unixepoch()-1 WHERE job='mail'");
  const expired = (await api("/api/v2/admin/system/status")).jobs.find(
    (v) => v.job === "mail",
  );
  assert.equal(expired.status, "abandoned");
  const secondGate = gate("second"),
    replacement = record("mail", "hold", "second");
  await secondGate.arrived;
  const replacementOwner = (
    await one("SELECT lease_owner FROM job_state WHERE job='mail'")
  ).lease_owner;
  assert.notEqual(replacementOwner, owner);
  firstGate.open();
  const late = await active;
  assert.equal(late.error_code, "lease_lost");
  assert.equal(
    (await one("SELECT lease_owner FROM job_state WHERE job='mail'"))
      .lease_owner,
    replacementOwner,
  );
  assert.equal(
    (await one("SELECT status FROM job_runs WHERE id=?", owner)).status,
    "abandoned",
  );
  secondGate.open();
  assert.equal((await replacement).status, "succeeded");
  const lease = await one(
    "SELECT total_runs,total_failures,consecutive_failures,lease_owner FROM job_state WHERE job='mail'",
  );
  assert.deepEqual(lease, {
    total_runs: 2,
    total_failures: 1,
    consecutive_failures: 0,
    lease_owner: null,
  });
  console.log(
    "✓ Concurrent lease exclusion, crash recovery and stale completion fencing in real workerd/D1",
  );

  assert.equal((await record("traffic_reset", "fail")).status, "failed");
  assert.equal((await record("traffic_reset", "partial")).status, "partial");
  const failure = await one(
    "SELECT total_failures,consecutive_failures FROM job_state WHERE job='traffic_reset'",
  );
  assert.deepEqual(failure, { total_failures: 2, consecutive_failures: 2 });
  assert.ok(
    !JSON.stringify(
      (await db.prepare("SELECT * FROM job_runs").all()).results,
    ).includes("secret-body"),
  );
  assert.ok(
    !JSON.stringify(
      (await db.prepare("SELECT * FROM job_runs").all()).results,
    ).includes("secret-provider-name"),
  );
  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<250) INSERT INTO job_runs(id,job,trigger_source,status,started_at,finished_at) SELECT 'history-'||x,'traffic_reset','test','succeeded',1,2 FROM n",
  );
  const latest = await record("traffic_reset", "success");
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM job_runs WHERE job='traffic_reset'"))
      .n,
    100,
  );
  assert.equal(
    (await one("SELECT status FROM job_runs WHERE id=?", latest.run_id)).status,
    "succeeded",
  );
  console.log(
    "✓ Failed/partial counters, allowlisted error categories and capped per-job history",
  );

  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<220) INSERT INTO email_challenge(id,email,purpose,code_hash,created_at,expires_at) SELECT 'old-code-'||x,'expired-'||x||'@example.test','register',printf('%064d',x),1,2 FROM n",
  );
  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<220) INSERT INTO email_send_cooldown(bucket,next_at) SELECT 'old-mail-'||x,1 FROM n",
  );
  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<220) INSERT INTO mail_outbox(id,from_email,to_email,subject,body,available_at,expires_at,created_at) SELECT 'expired-mail-'||x,'from@example.test','to@example.test','subject','sensitive expired code',1,2,unixepoch() FROM n",
  );
  await run(
    "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<220) INSERT INTO mail_outbox(id,status,available_at,expires_at,created_at) SELECT 'sent-mail-'||x,'sent',1,2,1 FROM n",
  );
  await run("UPDATE job_state SET next_allowed_at=0 WHERE job='mail'");
  const mail = await api("/api/v2/admin/system/jobs/run", { job: "mail" });
  assert.equal(mail.status, "succeeded");
  assert.equal((await one("SELECT COUNT(*) AS n FROM email_challenge")).n, 20);
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM email_send_cooldown")).n,
    20,
  );
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM mail_outbox WHERE status='pending'"))
      .n,
    20,
  );
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM mail_outbox WHERE status='sent'")).n,
    20,
  );
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM mail_outbox WHERE status='expired' AND body IS NOT NULL",
      )
    ).n,
    0,
  );
  console.log(
    "✓ Mail expiry, challenge/cooldown cleanup and outbox retention are bounded; expired bodies are cleared",
  );

  await run(
    "CREATE TRIGGER fixture_cleanup_failure BEFORE DELETE ON sessions WHEN OLD.token_hash LIKE 'expired-%' BEGIN SELECT RAISE(ABORT,'fixture_secret_user@example.test'); END",
  );
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() });
  const afterFailure = await api("/api/v2/admin/system/status");
  assert.equal(
    afterFailure.jobs.find((v) => v.job === "cleanup").status,
    "failed",
  );
  assert.equal(
    afterFailure.jobs.find((v) => v.job === "cleanup").last_error_code,
    "database_error",
  );
  for (const job of ["traffic_reset", "mail"])
    assert.equal(
      afterFailure.jobs.find((v) => v.job === job).status,
      "succeeded",
    );
  assert.ok(!JSON.stringify(afterFailure).includes("fixture_secret"));
  await run("DROP TRIGGER fixture_cleanup_failure");
  assert.ok(
    (
      await one(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action='system.job_run'",
      )
    ).n >= 3,
  );
  console.log(
    "✓ A failing cleanup does not block subsequent Cron jobs; state and audit contain no provider payloads",
  );
  console.log(
    "Operations integration checks passed. All databases were temporary; no external provider was called.",
  );
} finally {
  for (const value of gates.values()) value.open();
  if (mf) await mf.dispose();
  await rm(temporary, { recursive: true, force: true });
}
