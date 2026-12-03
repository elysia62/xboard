import { required } from "./test-types.ts";
import type { SqlValue, SqlRow, ApiEnvelope } from "./test-types.ts";
import type { SystemStatus, JobRunResult } from "@xboard/api-client";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { installSchema } from "./sql.ts";
import { seedSite } from "./site-fixture.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(join(tmpdir(), "xboard-operations-"));
let mf: Miniflare | undefined;
const gates = new Map<
  string,
  { released: Promise<void>; arrive: () => void; open: () => void }
>();
function gate(name: string) {
  let open!: () => void, arrive!: () => void;
  const released = new Promise<void>((resolve) => {
    open = resolve;
  });
  const arrived = new Promise<void>((resolve) => {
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
          type: v.endsWith(".wasm")
            ? ("CompiledWasm" as const)
            : ("ESModule" as const),
          path: join(build, v),
        })),
    ],
    compatibilityDate: "2026-11-17",
    d1Databases: ["DB"],
    kvNamespaces: ["CACHE"],
    bindings: {
      ENVIRONMENT: "development",
    },
    outboundService: async (request: import("miniflare").Request) => {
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
  await installSchema(db);
  await seedSite(db);
  const run = (sql: string, ...values: SqlValue[]) =>
    db
      .prepare(sql)
      .bind(...values)
      .run();
  const one = <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
    db
      .prepare(sql)
      .bind(...values)
      .first<T>();
  const adminToken = "a".repeat(64),
    userToken = "b".repeat(64);
  await run(
    "INSERT INTO v2_user(id,email,password,uuid,token,is_admin) VALUES(1,'admin@example.test','unused','admin-uuid','admin-token',1),(2,'user@example.test','unused','user-uuid','user-token',0)",
  );
  for (const [id, token] of [
    [1, adminToken],
    [2, userToken],
  ] as const)
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+86400)",
      createHash("sha256").update(token).digest("hex"),
      id,
    );
  async function request<T = unknown>(
    path: string,
    body?: unknown,
    token = adminToken,
  ) {
    const response = await worker.fetch("https://api.test" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, value: (await response.json()) as T };
  }
  async function api<T = unknown>(
    path: string,
    body?: unknown,
    token = adminToken,
  ): Promise<T> {
    const r = await request<ApiEnvelope<T>>(path, body, token);
    assert.equal(r.status, 200, JSON.stringify(r));
    return r.value.data;
  }
  const initial = await api<SystemStatus>("/api/v2/admin/system/status");
  assert.equal(initial.jobs.length, 2);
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
  assert.equal(
    required(await one<{ n: number }>("SELECT COUNT(*) AS n FROM job_state")).n,
    0,
  );
  console.log(
    "✓ Admin-only status/recovery routes, two idle tasks and strict task allowlist",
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
  const bounded = await api<SystemStatus>("/api/v2/admin/system/status");
  assert.deepEqual(bounded.backlog.expired_login_attempts, {
    count: 1000,
    capped: true,
  });
  const cleanup = await api<JobRunResult>("/api/v2/admin/system/jobs/run", {
    job: "cleanup",
  });
  assert.equal(cleanup.status, "succeeded");
  assert.equal(cleanup.counts.sessions_deleted, 200);
  assert.equal(cleanup.counts.login_attempts_deleted, 200);
  assert.equal(cleanup.counts.online_devices_deleted, 200);
  assert.equal(cleanup.counts.traffic_events_deleted, 1);
  assert.equal(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM sessions WHERE expires_at=1",
      ),
    ).n,
    20,
  );
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM online_device"),
    ).n,
    20,
  );
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_batch"),
    ).n,
    1,
  );
  assert.equal(
    required(
      await one<{ n: number }>("SELECT COUNT(*) AS n FROM traffic_event"),
    ).n,
    0,
  );
  assert.deepEqual(
    await one<{ u: number; d: number }>("SELECT u,d FROM user_traffic_daily"),
    {
      u: 1,
      d: 2,
    },
  );
  const cooldown = await api<JobRunResult>("/api/v2/admin/system/jobs/run", {
    job: "cleanup",
  });
  assert.equal(cooldown.status, "skipped");
  assert.equal(cooldown.error_code, "job_cooldown");
  console.log(
    "✓ Bounded cleanup batches, capped backlog counts, manual cooldown, daily totals and report identities retained",
  );

  async function record(
    job: import("@xboard/api-client").ScheduledJobName,
    mode: string,
    key?: string,
  ) {
    const r = await request<JobRunResult>("/__operations/record", {
      job,
      mode,
      key,
    });
    assert.equal(r.status, 200);
    return r.value;
  }
  const priorRuns = required(
    await one<{ total_runs: number }>(
      "SELECT total_runs FROM job_state WHERE job='cleanup'",
    ),
  ).total_runs;
  const firstGate = gate("first");
  const active = record("cleanup", "hold", "first");
  await firstGate.arrived;
  const owner = required(
    await one<{ lease_owner: string | null }>(
      "SELECT lease_owner FROM job_state WHERE job='cleanup'",
    ),
  ).lease_owner;
  const competitors = await Promise.all(
    Array.from({ length: 5 }, () => record("cleanup", "success")),
  );
  assert.ok(
    competitors.every(
      (v) => v.status === "skipped" && v.error_code === "job_busy",
    ),
  );
  assert.equal(
    required(
      await one<{ total_runs: number }>(
        "SELECT total_runs FROM job_state WHERE job='cleanup'",
      ),
    ).total_runs,
    priorRuns + 1,
  );
  await run(
    "UPDATE job_state SET lease_until=unixepoch()-1 WHERE job='cleanup'",
  );
  const expired = (
    await api<SystemStatus>("/api/v2/admin/system/status")
  ).jobs.find((v) => v.job === "cleanup");
  assert.equal(required(expired).status, "abandoned");
  const secondGate = gate("second"),
    replacement = record("cleanup", "hold", "second");
  await secondGate.arrived;
  const replacementOwner = required(
    await one<{ lease_owner: string | null }>(
      "SELECT lease_owner FROM job_state WHERE job='cleanup'",
    ),
  ).lease_owner;
  assert.notEqual(replacementOwner, owner);
  required(firstGate).open();
  const late = await active;
  assert.equal(late.error_code, "lease_lost");
  assert.equal(
    required(
      await one<{ lease_owner: string | null }>(
        "SELECT lease_owner FROM job_state WHERE job='cleanup'",
      ),
    ).lease_owner,
    replacementOwner,
  );
  assert.equal(
    required(
      await one<{ status: string }>(
        "SELECT status FROM job_runs WHERE id=?",
        owner,
      ),
    ).status,
    "abandoned",
  );
  required(secondGate).open();
  assert.equal((await replacement).status, "succeeded");
  const lease = await one<{
    total_runs: number;
    total_failures: number;
    consecutive_failures: number;
    lease_owner: string | null;
  }>(
    "SELECT total_runs,total_failures,consecutive_failures,lease_owner FROM job_state WHERE job='cleanup'",
  );
  assert.deepEqual(lease, {
    total_runs: priorRuns + 2,
    total_failures: 1,
    consecutive_failures: 0,
    lease_owner: null,
  });
  console.log(
    "✓ Concurrent lease exclusion, crash recovery and stale completion fencing in real workerd/D1",
  );

  assert.equal((await record("traffic_reset", "fail")).status, "failed");
  assert.equal((await record("traffic_reset", "partial")).status, "partial");
  const failure = await one<{
    total_failures: number;
    consecutive_failures: number;
  }>(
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
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM job_runs WHERE job='traffic_reset'",
      ),
    ).n,
    100,
  );
  assert.equal(
    required(
      await one<{ status: string }>(
        "SELECT status FROM job_runs WHERE id=?",
        latest.run_id,
      ),
    ).status,
    "succeeded",
  );
  console.log(
    "✓ Failed/partial counters, allowlisted error categories and capped per-job history",
  );

  assert.equal(
    (await request("/api/v2/admin/system/jobs/run", { job: "mail" })).status,
    422,
  );

  await run(
    "CREATE TRIGGER fixture_cleanup_failure BEFORE DELETE ON sessions WHEN OLD.token_hash LIKE 'expired-%' BEGIN SELECT RAISE(ABORT,'fixture_secret_user@example.test'); END",
  );
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date() });
  const afterFailure = await api<SystemStatus>("/api/v2/admin/system/status");
  assert.equal(
    required(afterFailure.jobs.find((v) => v.job === "cleanup")).status,
    "failed",
  );
  assert.equal(
    required(afterFailure.jobs.find((v) => v.job === "cleanup"))
      .last_error_code,
    "database_error",
  );
  for (const job of ["traffic_reset"] as const)
    assert.equal(
      required(afterFailure.jobs.find((v) => v.job === job)).status,
      "succeeded",
    );
  assert.ok(!JSON.stringify(afterFailure).includes("fixture_secret"));
  await run("DROP TRIGGER fixture_cleanup_failure");
  assert.ok(
    required(
      await one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action='system.job_run'",
      ),
    ).n >= 2,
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
