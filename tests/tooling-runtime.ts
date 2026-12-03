import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { required } from "./test-types.ts";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(join(tmpdir(), "xboard-tooling-runtime-"));
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" };
let workerProcess: ChildProcessByStdio<null, Readable, Readable> | undefined;
let isolatedProcessGroup = false;
async function closeWorker() {
  const child = workerProcess;
  workerProcess = undefined;
  if (!child) return;
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", () => resolve());
  });
  try {
    if (isolatedProcessGroup) process.kill(-required(child.pid), "SIGTERM");
    else child.kill("SIGTERM");
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ESRCH")) throw e;
  }
  await Promise.race([
    exited,
    new Promise((resolve) => setTimeout(resolve, 2000)),
  ]);
  try {
    if (isolatedProcessGroup) process.kill(-required(child.pid), "SIGKILL");
    else child.kill("SIGKILL");
  } catch (e) {
    if (!(e instanceof Error && "code" in e && e.code === "ESRCH")) throw e;
  }
}
async function run(command: [string, ...string[]], cwd = temp) {
  const child = spawn(command[0], command.slice(1), {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "",
    errors = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (errors += data));
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  assert.equal(code, 0, output + errors);
  return output;
}
try {
  const fixture = join(temp, "checkout");
  await mkdir(fixture);
  await cp(join(root, "scripts"), join(fixture, "scripts"), {
    recursive: true,
  });
  await symlink(join(root, "node_modules"), join(fixture, "node_modules"));
  await mkdir(join(fixture, "packages/contracts/src"), { recursive: true });
  await cp(
    join(root, "packages/contracts/src/subscription-path.ts"),
    join(fixture, "packages/contracts/src/subscription-path.ts"),
  );
  for (const directory of [
    "apps/api/src",
    "packages/database/migrations",
    "crates",
  ])
    await mkdir(join(fixture, directory), { recursive: true });
  await cp(join(root, "build/worker"), join(fixture, "build/worker"), {
    recursive: true,
  });
  const schemaFile = "packages/database/migrations/0001_schema.sql";
  await cp(join(root, schemaFile), join(fixture, schemaFile));
  await writeFile(
    join(fixture, "apps/api/src/index.ts"),
    "export default {fetch:()=>new Response('fixture')};\n",
  );
  await writeFile(
    join(fixture, "package.json"),
    JSON.stringify({ type: "module" }),
  );
  const config = {
    name: "xboard-offline-runtime-fixture",
    main: "src/index.ts",
    compatibility_date: "2026-11-17",
    preview_urls: false,
    vars: {},
    assets: {
      directory: "../web/dist",
      binding: "ASSETS",
      html_handling: "none",
      not_found_handling: "none",
      run_worker_first: ["/*", "!/assets/*", "!/admin/assets/*"],
    },
    d1_databases: [
      {
        binding: "DB",
        database_name: "offline-fixture",
        database_id: "8f82e6a2-39e7-4d77-a2dc-9cdf98a8be44",
        migrations_dir: "../../packages/database/migrations",
      },
    ],
    kv_namespaces: [
      { binding: "CACHE", id: "cf5e83be393e4f1ca377f4edb03f7052" },
    ],
  };
  await writeFile(
    join(fixture, "apps/api/wrangler.jsonc"),
    JSON.stringify(config),
  );
  const directory = join(fixture, "apps/web"),
    dist = join(directory, "dist");
  await mkdir(join(dist, "admin/assets"), { recursive: true });
  await mkdir(join(dist, "assets"), { recursive: true });
  await mkdir(join(dist, "api/v1/guest/comm"), { recursive: true });
  await mkdir(join(dist, "api/v1/passport/auth"), { recursive: true });
  await writeFile(join(dist, "index.html"), "<!doctype html>User fixture");
  await writeFile(
    join(dist, "admin/index.html"),
    "<!doctype html>Admin fixture",
  );
  await writeFile(join(dist, "404.html"), "<!doctype html>Not found");
  await cp(join(root, "apps/web/public/_headers"), join(dist, "_headers"));
  await cp(
    join(root, "apps/web/public/.assetsignore"),
    join(dist, ".assetsignore"),
  );
  await writeFile(join(dist, "assets/user.js"), "USER_ASSET");
  await writeFile(join(dist, "admin/assets/admin.js"), "ADMIN_ASSET");
  // Deliberate colliding static paths must never replace API or subscription handlers.
  await writeFile(join(dist, "api/v1/guest/comm/config"), "SHADOWED_API");
  await writeFile(join(dist, "api/v1/passport/auth/login"), "SHADOWED_LOGIN");
  await mkdir(join(dist, "feed"), { recursive: true });
  await writeFile(join(dist, "feed/not-a-token"), "SHADOWED_SUBSCRIPTION");
  const wrangler = join(root, "node_modules/.bin/wrangler");
  const dbConfig = join(fixture, "apps/api/wrangler.jsonc");
  const originalDb = join(fixture, "apps/api/.wrangler/state"),
    restoredDb = join(temp, "restored-db");
  await run(["bun", join(fixture, "scripts/setup-local.ts")]);
  await run([
    wrangler,
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    originalDb,
    "--config",
    dbConfig,
    "--command",
    `INSERT INTO v2_settings(key,value) VALUES('site','{"subscribe_path":"feed"}') ON CONFLICT(key) DO UPDATE SET value=excluded.value;`,
  ]);
  // Local setup creates a dev override; this runtime deliberately exercises the default production environment.
  await rm(join(fixture, "apps/api/.dev.vars"));
  const runtimeConfig = join(fixture, "apps/api/runtime.json");
  const routingAudit = join(fixture, "apps/api/routing-audit.mjs");
  await writeFile(
    routingAudit,
    `import app from '../../build/worker/index.js';
export default { ...app, async fetch(request, env, ctx) {
  const response = await app.fetch(request, env, ctx);
  const result = new Response(response.body, response);
  result.headers.set('x-test-worker-invoked', '1');
  return result;
}};\n`,
  );
  await writeFile(
    runtimeConfig,
    JSON.stringify({
      ...config,
      main: "routing-audit.mjs",
      // Wrangler needs its local middleware bundle to expose --test-scheduled.
      no_bundle: false,
      find_additional_modules: false,
      rules: [
        { type: "CompiledWasm", globs: ["**/*.wasm"], fallthrough: false },
      ],
      triggers: { crons: ["*/5 * * * *"] },
    }),
  );
  let runtimeLog = "";
  workerProcess = spawn(
    wrangler,
    [
      "dev",
      "--config",
      runtimeConfig,
      "--assets",
      dist,
      "--ip",
      "127.0.0.1",
      "--port",
      "0",
      "--inspector-port",
      "0",
      "--local",
      "--test-scheduled",
      "--persist-to",
      originalDb,
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: fixture,
      env: {
        ...env,
        CLOUDFLARE_API_TOKEN: "",
        CLOUDFLARE_ACCOUNT_ID: "",
        CLOUDFLARE_API_KEY: "",
        CLOUDFLARE_EMAIL: "",
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    if (process.platform === "linux") {
      const group = async (pid: number) => {
        const line = await readFile(`/proc/${pid}/stat`, "utf8");
        const fields = line.slice(line.lastIndexOf(")") + 2).split(" ");
        return { group: Number(fields[2]), session: Number(fields[3]) };
      };
      const own = await group(process.pid),
        child = await group(required(workerProcess.pid));
      assert.equal(child.group, workerProcess.pid);
      assert.equal(child.session, workerProcess.pid);
      assert.notEqual(child.group, own.group);
      isolatedProcessGroup = true;
      console.log(
        `✓ local Wrangler owns isolated process group ${child.group}; test parent group ${own.group}`,
      );
    }
    const address = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () =>
          reject(new Error("Local Worker readiness timeout: " + runtimeLog)),
        25000,
      );
      const consume = (chunk: Buffer) => {
        runtimeLog += chunk;
        const match = runtimeLog.match(/Ready on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(required(match[1]));
        }
      };
      required(workerProcess).stdout.on("data", consume);
      required(workerProcess).stderr.on("data", consume);
      required(workerProcess).once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      required(workerProcess).once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error("Local Worker exited " + code + ": " + runtimeLog));
      });
    });
    const fetchLocal = (path: string, init: RequestInit = {}) =>
      fetch(address + path, {
        redirect: "manual",
        ...init,
        signal: AbortSignal.timeout(15000),
      });
    for (const [path, html] of [
      ["/", "User fixture"],
      ["/subscription?format=clash", "User fixture"],
      ["/admin/", "Admin fixture"],
      ["/admin/users?search=local", "Admin fixture"],
      ["/assets/user.js", "USER_ASSET"],
      ["/admin/assets/admin.js", "ADMIN_ASSET"],
    ] as const) {
      const response = await fetchLocal(path);
      assert.equal(response.status, 200, path + ": " + runtimeLog);
      assert.equal(
        response.headers.get("location"),
        null,
        path + " must not redirect",
      );
      assert.ok((await response.text()).includes(html), path);
      assert.match(
        response.headers.get("content-security-policy") ?? "",
        /default-src 'self'/,
      );
      assert.equal(response.headers.get("x-frame-options"), "DENY");
      assert.equal(
        response.headers.has("x-test-worker-invoked"),
        !path.includes("/assets/"),
        path +
          " must invoke the Worker only for navigation, not bundled assets",
      );
    }
    const redirect = await fetchLocal("/admin?entry=1");
    assert.equal(redirect.status, 308);
    const location = new URL(
      required(redirect.headers.get("location")),
      address,
    );
    assert.equal(location.pathname, "/admin/");
    assert.equal(location.search, "?entry=1");
    for (const path of [
      "/assets/missing.js",
      "/admin/assets/missing.wasm",
      "/admin/missing.css",
    ]) {
      const response = await fetchLocal(path);
      assert.equal(response.status, 404, path);
      const body = await response.text();
      assert.ok(
        !body.includes("User fixture") && !body.includes("Admin fixture"),
      );
    }
    const head = await fetchLocal("/admin/users", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.match(
      head.headers.get("content-security-policy") ?? "",
      /wasm-unsafe-eval/,
    );
    assert.equal(
      (await fetchLocal("/admin/users", { method: "POST", body: "blocked" }))
        .status,
      405,
    );
    const subscription = await fetchLocal("/feed/not-a-token");
    assert.equal(subscription.status, 403);
    assert.ok(((await subscription.json()) as { error?: unknown }).error);
    const guest = await fetchLocal("/api/v1/guest/comm/config");
    assert.equal(guest.status, 200);
    assert.ok(((await guest.json()) as { data?: unknown }).data);
    const login = await fetchLocal("/api/v1/passport/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: address,
      },
      body: "{}",
    });
    assert.equal(login.status, 422);
    assert.ok(((await login.json()) as { error?: unknown }).error);
    for (const path of ["/api", "/api/v1/unknown-not-found"]) {
      const response = await fetchLocal(path);
      assert.equal(response.status, 404);
      assert.ok(((await response.json()) as { error?: unknown }).error);
    }
    const cron = await fetchLocal(
      "/__scheduled?cron=" + encodeURIComponent("*/5 * * * *"),
    );
    assert.equal(cron.status, 200, await cron.text());
    console.log(
      "✓ actual single Worker ASSETS preserves user/admin routing, static 404, HEAD/CSP; API/subscription win over colliding files, API POST/JSON 404 and Cron remain active",
    );
  } finally {
    await closeWorker();
  }
  await rm(runtimeConfig);
  await rm(routingAudit);
  const cronRows = JSON.parse(
    await run([
      wrangler,
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      originalDb,
      "--config",
      dbConfig,
      "--command",
      "SELECT DISTINCT job FROM job_runs WHERE status='succeeded' ORDER BY job;",
      "--json",
    ]),
  );
  assert.deepEqual(
    cronRows[0].results.map((row: { job: string }) => row.job),
    ["cleanup", "traffic_reset"],
    "Scheduled Worker completes the two supported maintenance jobs",
  );
  await run([
    wrangler,
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    originalDb,
    "--config",
    dbConfig,
    "--command",
    "INSERT INTO v2_settings(key,value) VALUES('backup_fixture','12345')",
  ]);
  const seed = join(temp, "seed.sql");
  const noticeBody =
    "Literal 'quoted'; -- not a comment\n/* not a block */ CREATE TRIGGER bogus BEGIN; SELECT 'END;'; 中文换行";
  await writeFile(
    seed,
    `
INSERT INTO v2_server_group(id,name) VALUES(1,'Backup-fixture');
INSERT INTO v2_plan(id,name,group_id,transfer_enable,reset_policy,renew) VALUES(1,'Fixture',1,1000000,'monthly',1);
INSERT INTO v2_user(id,email,password,uuid,token,is_admin) VALUES(1,'backup-admin@example.test','unused-fixture-hash','e45ca8ea-6086-4dc2-b54f-e9b9cd502784','123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0',1);
INSERT INTO v2_user(id,email,password,uuid,token) VALUES(2,'backup-user@example.test','unused-fixture-hash','e45ca8ea-6086-4dc2-b54f-e9b9cd502785','223456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0');
INSERT INTO account_registration(user_id,expected_revision) SELECT 2,value FROM revisions WHERE key='settings';
INSERT INTO user_service_change(user_id,actor_id,request_id,request_json,expected_version,note,plan_id,group_id,transfer_enable,expired_at,speed_limit,device_limit,reset_policy,reset_usage,before_json,after_json)
SELECT 2,1,'backup-assignment','{}',config_version,'Backup explicit administrator assignment',1,1,1000000,unixepoch()+86400*30,50,3,'monthly',1,
json_object('plan_id',plan_id,'group_id',group_id,'transfer_enable',transfer_enable,'expired_at',expired_at),
json_object('plan_id',1,'group_id',1,'transfer_enable',1000000,'expired_at',unixepoch()+86400*30,'reset_day',CAST(strftime('%d','now') AS INTEGER),'reset_month',CAST(strftime('%m','now') AS INTEGER),'next_reset_at',unixepoch()+86400*28) FROM v2_user WHERE id=2;
INSERT INTO v2_server(id,name,type,host,port,server_port,group_ids) VALUES(1,'Backup node','vmess','127.0.0.1',1443,1443,'[1]');
INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at,ingest_owner) VALUES(1,'backup-batch','fixture',unixepoch(),'fixture');
INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at) VALUES(1,'backup-batch',2,100,200,100,200,unixepoch());
INSERT INTO node_report_batch(node_id,report_id,payload_hash,ingest_owner,created_at) VALUES(1,'backup-report','fixture','fixture',unixepoch());
INSERT INTO node_online_connection(node_id,user_id,connections) VALUES(1,2,2);
INSERT INTO node_status(node_id,last_seen_at,metrics_json,metrics_updated_at,online_updated_at) VALUES(1,unixepoch(),'{"active_connections":2}',unixepoch(),unixepoch());
INSERT INTO v2_server_machine(id,name,token_hash) VALUES(1,'Backup machine','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
UPDATE v2_server SET machine_id=1 WHERE id=1;
INSERT INTO v2_server_machine_load_history(machine_id,slot,cpu,mem_total,mem_used,disk_total,disk_used,net_in_speed,net_out_speed,recorded_at)
VALUES(1,(unixepoch()/60)%1440,12.5,1024,256,2048,512,12.5,25.5,unixepoch());
INSERT INTO renewal_batch(id,actor_id,request_hash,ingest_owner,name,quantity) VALUES('backup-code-batch',1,'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','backup-owner','Backup renewal',1);
INSERT INTO renewal_code(id,batch_id,code_hash,code_hint,plan_id,days,max_uses,per_user_limit) VALUES(1,'backup-code-batch','cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc','XB-••••-CCCC',1,7,3,3);
INSERT INTO renewal_redemption(id,code_id,user_id,request_id,expected_version,code_revision,plan_id,plan_name,days,reset_traffic,old_expired_at,new_expired_at,before_json,after_json)
SELECT 1,1,id,'backup-redemption',config_version,1,1,'Fixture',7,0,expired_at,expired_at+7*86400,
json_object('expired_at',expired_at,'u',u,'d',d),json_object('reset_day',reset_day,'reset_month',reset_month,'next_reset_at',next_reset_at) FROM v2_user WHERE id=2;
INSERT INTO v2_notice(id,title,content,img_url,tags,popup,revision,sort) VALUES(1,'Restore quotes '' and ; statements','${noticeBody.replaceAll("'", "''")}', 'https://images.example.test/backup.png','["恢复","backup"]',1,4,3);
INSERT INTO node_traffic(node_id,u,d,revision,reset_at) VALUES(1,100,200,2,unixepoch()-10);
INSERT INTO v2_knowledge(id,title,category,content,language,revision) VALUES(1,'恢复指南','备份','验证恢复后的权益与续费记录。','zh-CN',3),(2,'Restore guide','Backup','Verify service rights after restore.','en',2);
INSERT INTO v2_knowledge(id,title,category,content) VALUES(9001,'Deleted guide','Backup','Retired article identity');
DELETE FROM v2_knowledge WHERE id=9001;
`,
  );
  await run([
    wrangler,
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    originalDb,
    "--config",
    dbConfig,
    "--file",
    seed,
  ]);
  type BackupRow = { [key: string]: string | number | null };
  async function query(state: string, sql: string): Promise<BackupRow[][]> {
    const result = JSON.parse(
      await run([
        wrangler,
        "d1",
        "execute",
        "DB",
        "--local",
        "--persist-to",
        state,
        "--config",
        dbConfig,
        "--command",
        sql,
        "--json",
      ]),
    );
    return result.map((item: { results: BackupRow[] }) => item.results);
  }
  const snapshotTables = [
    "d1_migrations",
    "v2_user",
    "traffic_batch",
    "traffic_event",
    "user_traffic_daily",
    "server_group_members",
    "revisions",
    "v2_notice",
    "node_traffic",
    "v2_plan",
    "user_service_change",
    "node_report_batch",
    "node_online_connection",
    "node_status",
    "node_user_snapshot",
    "v2_server",
    "v2_server_machine",
    "v2_server_machine_load_history",
    "account_registration",
    "renewal_batch",
    "renewal_code",
    "renewal_redemption",
    "v2_knowledge",
  ];
  const snapshotSql =
    snapshotTables
      .map(
        (table) =>
          `SELECT * FROM ${table} ORDER BY ${
            table === "traffic_batch"
              ? "node_id,batch_id"
              : table === "node_report_batch"
                ? "node_id,report_id"
                : table === "node_online_connection"
                  ? "node_id,user_id"
                  : "rowid"
          }`,
      )
      .join(";") +
    ";SELECT name,seq FROM sqlite_sequence ORDER BY name;SELECT * FROM plan_capacity_usage ORDER BY plan_id;SELECT name,sql FROM sqlite_master WHERE type IN('trigger','view') ORDER BY name;";
  const before = await query(originalDb, snapshotSql);
  const rows = (table: string) =>
    required(before[snapshotTables.indexOf(table)]);
  assert.deepEqual(
    rows("d1_migrations").map((row) => row.name),
    ["0001_schema.sql"],
  );
  const account = rows("v2_user").find((user) => user.id === 2);
  assert.ok(account);
  assert.equal(account.plan_id, 1);
  assert.equal(account.u, 100);
  assert.equal(account.d, 200);
  assert.equal(account.service_generation, 2);
  assert.equal(rows("v2_notice")[0]!.content, noticeBody);
  assert.equal(rows("v2_notice")[0]!.popup, 1);
  assert.equal(rows("v2_notice")[0]!.revision, 4);
  assert.deepEqual(JSON.parse(String(rows("v2_notice")[0]!.tags)), [
    "恢复",
    "backup",
  ]);
  assert.equal(rows("node_traffic")[0]!.u, 100);
  assert.equal(rows("node_traffic")[0]!.revision, 2);
  assert.equal(rows("user_service_change").length, 1);
  assert.equal(rows("account_registration").length, 1);
  assert.equal(rows("renewal_code")[0]!.used_count, 1);
  assert.equal(rows("v2_server_machine_load_history")[0]!.cpu, 12.5);
  assert.equal(rows("v2_knowledge")[0]!.language, "zh-CN");
  assert.equal(rows("v2_knowledge")[0]!.revision, 3);
  assert.ok(
    required(before.at(-1)).some((trigger) => trigger.name === "renewal_apply"),
  );
  const backup = join(temp, "backup.sql");
  await run([
    "bun",
    join(fixture, "scripts/backup.ts"),
    "--local",
    "--out",
    backup,
  ]);
  await run([
    wrangler,
    "d1",
    "execute",
    "DB",
    "--local",
    "--persist-to",
    restoredDb,
    "--config",
    dbConfig,
    "--file",
    backup,
  ]);
  const restored = JSON.parse(
    await run([
      wrangler,
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      restoredDb,
      "--config",
      dbConfig,
      "--command",
      "SELECT value FROM v2_settings WHERE key='backup_fixture'",
      "--json",
    ]),
  );
  assert.equal(restored[0].results[0].value, "12345");
  await run([
    "bun",
    join(fixture, "scripts/setup-local.ts"),
    "--persist-to",
    restoredDb,
  ]);
  assert.deepEqual(
    await query(restoredDb, snapshotSql),
    before,
    "restore preserves assigned entitlements, code usage, traffic/counters, machines, notices, guides and trigger definitions exactly",
  );
  const restoredGuide = await query(
    restoredDb,
    "INSERT INTO v2_knowledge(title,category,content) VALUES('New after restore','Backup','Fresh identity') RETURNING id;",
  );
  assert.ok(
    Number(required(required(restoredGuide[0])[0]).id) > 9001,
    "A restored knowledge database must not reuse a deleted article ID",
  );
  assert.deepEqual(
    (await query(restoredDb, "PRAGMA foreign_key_check;"))[0],
    [],
  );
  assert.deepEqual(
    (
      await query(
        restoredDb,
        "SELECT name FROM sqlite_master WHERE name IN ('v2_ticket','ticket_attachment','v2_mail_template','v2_order','wallet_ledger') OR name LIKE 'retired_%';",
      )
    )[0],
    [],
  );
  await assert.rejects(
    () =>
      query(
        restoredDb,
        "UPDATE user_service_change SET note='Changed historical reason' WHERE id=1;",
      ),
    /immutable_service_change/,
  );
  await assert.rejects(
    () => query(restoredDb, "DELETE FROM renewal_redemption WHERE id=1;"),
    /immutable_renewal_record/,
  );
  await assert.rejects(
    () => query(restoredDb, "UPDATE traffic_event SET billed_u=0 WHERE id=1;"),
    /immutable_traffic/,
  );
  const renewalWrite = `INSERT INTO renewal_redemption(code_id,user_id,request_id,expected_version,code_revision,plan_id,plan_name,days,reset_traffic,old_expired_at,new_expired_at,before_json,after_json)
    SELECT 1,2,'backup-after-restore',config_version,1,1,'Fixture',7,0,expired_at,expired_at+7*86400,
      json_object('expired_at',expired_at,'u',u,'d',d),
      json_object('reset_day',reset_day,'reset_month',reset_month,'next_reset_at',next_reset_at)
    FROM v2_user WHERE id=2 ON CONFLICT(user_id,request_id) DO NOTHING;`;
  const renewed = await query(
    restoredDb,
    renewalWrite +
      renewalWrite +
      "SELECT expired_at,service_generation,u,d FROM v2_user WHERE id=2;SELECT used_count FROM renewal_code WHERE id=1;",
  );
  assert.equal(
    required(required(renewed.at(-2))[0]).expired_at,
    Number(account.expired_at) + 7 * 86400,
  );
  assert.equal(
    required(required(renewed.at(-2))[0]).service_generation,
    Number(account.service_generation) + 1,
  );
  assert.equal(required(required(renewed.at(-2))[0]).u, 100);
  assert.equal(
    required(required(renewed.at(-1))[0]).used_count,
    2,
    "restored renewal trigger applies a retried code exactly once",
  );
  const reportWrite =
    "INSERT INTO traffic_batch(node_id,batch_id,payload_hash,created_at,ingest_owner) VALUES(1,'after-restore','after-restore',unixepoch(),'restore') ON CONFLICT(node_id,batch_id) DO NOTHING;" +
    "INSERT INTO traffic_event(node_id,batch_id,user_id,raw_u,raw_d,billed_u,billed_d,created_at) VALUES(1,'after-restore',2,7,11,7,11,unixepoch()) ON CONFLICT(node_id,batch_id,user_id) DO NOTHING;";
  const reported = await query(
    restoredDb,
    reportWrite + reportWrite + "SELECT u,d FROM v2_user WHERE id=2;",
  );
  assert.equal(required(required(reported.at(-1))[0]).u, 107);
  assert.equal(
    required(required(reported.at(-1))[0]).d,
    211,
    "restored traffic trigger applies repeated deltas exactly once",
  );
  console.log(
    "✓ real D1 export/restore preserves assignments, renewal codes/usages, node counters, fractional telemetry, complete notices, multilingual text and current immutable history; subsequent renewal/traffic retries apply once",
  );
  await writeFile(
    join(fixture, "scripts/record-runtime-fixture.ts"),
    'import {recordRelease,sourceDigests} from "./artifacts"; await recordRelease(await sourceDigests());\n',
  );
  await run(["bun", join(fixture, "scripts/record-runtime-fixture.ts")]);
  const output = await run([
    "bun",
    join(fixture, "scripts/deploy-cloud.ts"),
    "--dry-run",
  ]);
  assert.match(output, /dry.run.*(?:exit|passed)/i);
  assert.match(output, /compiled-wasm/);
  assert.ok(!output.includes("Ignoring duplicate module"));
  assert.ok(
    (await readdir(join(fixture, "build/worker"))).some((name) =>
      name.endsWith(".wasm"),
    ),
  );
  console.log(
    "✓ actual Wrangler frozen Worker --no-bundle dry run resolves the compiled WASM module; no remote operations",
  );
  console.log(
    "Deployment runtime regression passed using isolated directories and real build tools.",
  );
} finally {
  await closeWorker();
  await rm(temp, { recursive: true, force: true });
}
