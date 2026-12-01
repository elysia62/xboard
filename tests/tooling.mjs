import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Everything runs in a separate checkout-shaped directory with a deliberately
// fake Wrangler executable. No command can reach the operator's D1 or account.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temp = await mkdtemp(join(tmpdir(), "xboard-tooling-"));
const bunLookup = spawn("bun", ["-e", "console.log(process.execPath)"], {
  stdio: ["ignore", "pipe", "inherit"],
});
let bun = "";
for await (const chunk of bunLookup.stdout) bun += chunk;
await new Promise((resolve, reject) =>
  bunLookup.once("exit", (code) =>
    code === 0 ? resolve() : reject(new Error("Bun is required")),
  ),
);
bun = bun.trim();
const fixture = join(temp, "checkout");
const log = join(temp, "commands.jsonl");
const env = {
  ...process.env,
  PATH: `${join(temp, "bin")}:${process.env.PATH ?? ""}`,
  TOOLING_LOG: log,
  TOOLING_FIXTURE: fixture,
};
let count = 0;
async function run(script, args = [], options = {}) {
  const child = spawn(bun, [join(fixture, "scripts", script), ...args], {
    cwd: options.cwd ?? temp,
    env: { ...env, ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  if (options.error) {
    assert.notEqual(code, 0, output);
    assert.match(output, options.error);
  } else assert.equal(code, 0, output);
  return output;
}
async function commands() {
  try {
    return (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}
async function clearLog() {
  await writeFile(log, "");
}
async function record() {
  await run("record-fixture.ts");
}
async function json(path) {
  return JSON.parse(await readFile(join(fixture, path), "utf8"));
}
async function put(path, value) {
  await writeFile(
    join(fixture, path),
    typeof value === "string" ? value : JSON.stringify(value),
  );
}
async function check(label, fn) {
  await fn();
  count++;
  console.log(`✓ ${label}`);
}
const prod = {
  name: "fixture-api",
  main: "src/index.ts",
  compatibility_date: "2026-11-17",
  vars: {
    ENVIRONMENT: "production",
    APP_URL: "https://panel.valid-domain.dev",
    API_URL: "https://panel.valid-domain.dev",
    ALLOWED_ORIGINS: "https://panel.valid-domain.dev",
  },
  assets: {
    directory: "../web/dist",
    binding: "ASSETS",
    html_handling: "none",
    not_found_handling: "none",
    run_worker_first: ["/api", "/api/*", "/admin", "/s", "/s/*"],
  },
  d1_databases: [
    {
      binding: "DB",
      database_name: "fixture",
      database_id: "8f82e6a2-39e7-4d77-a2dc-9cdf98a8be44",
      migrations_dir: "../../packages/database/migrations",
    },
  ],
  kv_namespaces: [{ binding: "CACHE", id: "cf5e83be393e4f1ca377f4edb03f7052" }],
};
try {
  await mkdir(fixture, { recursive: true });
  await cp(join(root, "scripts"), join(fixture, "scripts"), {
    recursive: true,
  });
  await mkdir(join(fixture, "packages/contracts/src"), { recursive: true });
  await cp(
    join(root, "packages/contracts/src/subscription-path.ts"),
    join(fixture, "packages/contracts/src/subscription-path.ts"),
  );
  for (const directory of [
    "apps/api/src",
    "apps/web/dist/admin",
    "apps/user-web",
    "apps/admin-web",
    "packages/database/migrations",
    "packages/wasm/generated",
    "crates/demo/src",
    "build/worker",
    "node_modules/.bin",
  ])
    await mkdir(join(fixture, directory), { recursive: true });
  await mkdir(join(temp, "bin"));
  await put("package.json", { type: "module" });
  await put("Cargo.toml", "[workspace]\n");
  await put("Cargo.lock", "# fixture\n");
  await put("bun.lock", "fixture\n");
  await put("crates/demo/src/lib.rs", "pub fn value() -> u8 { 1 }\n");
  await put(
    "apps/api/src/index.ts",
    "export default {fetch:()=>new Response('ok')}\n",
  );
  await cp(
    join(root, "apps/api/wrangler.jsonc"),
    join(fixture, "apps/api/wrangler.jsonc"),
  );
  for (const name of [
    "index.html",
    "admin/index.html",
    "404.html",
    "_headers",
    ".assetsignore",
  ])
    await put(`apps/web/dist/${name}`, `fixture ${name}`);
  await put(
    "build/worker/index.js",
    "export default {fetch:()=>new Response('fixture')};\n",
  );
  await put("build/worker/module.wasm", "fixture wasm bytes");
  await put("packages/wasm/generated/xboard_wasm_bg.wasm", "built wasm");
  await put(
    "packages/database/migrations/0001_fixture.sql",
    "CREATE TABLE fixture(id INTEGER);\n",
  );
  await put(
    "packages/database/schema.sql",
    "-- Generated by bun run scripts/generate-schema.ts. Edit migrations, not this file.\n\n-- Migration: 0001_fixture.sql\nCREATE TABLE fixture(id INTEGER);\n",
  );
  await put(
    "scripts/record-fixture.ts",
    'import {recordRelease,sourceDigests} from "./artifacts"; await recordRelease(await sourceDigests());\n',
  );
  await put(
    "node_modules/.bin/wrangler",
    `#!${process.execPath}\n${String.raw`
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const at = (flag) => args[args.indexOf(flag) + 1];
const record = {args, cwd:process.cwd(), adminEnv:Boolean(process.env.XBOARD_ADMIN_PASSWORD), emailEnv:Boolean(process.env.XBOARD_ADMIN_EMAIL)};
if(args.includes('--file')) { record.sql=fs.readFileSync(at('--file'),'utf8'); record.fileMode=fs.statSync(at('--file')).mode & 0o777; }
if(args.includes('--config')) { record.config=JSON.parse(fs.readFileSync(at('--config'),'utf8').replace(/\/\/[^\n]*/g, '')); }
else if(fs.existsSync(path.join(process.cwd(),'wrangler.json'))) record.config=JSON.parse(fs.readFileSync(path.join(process.cwd(),'wrangler.json'),'utf8'));
fs.appendFileSync(process.env.TOOLING_LOG,JSON.stringify(record)+'\n');
if(process.env.TOOLING_FAIL_DRY_RUN && args.includes('--dry-run')) { console.error('simulated dry-run failure'); process.exit(9); }
if(args[0]==='deploy' && args.includes('--outdir')) { fs.mkdirSync(at('--outdir'),{recursive:true}); fs.writeFileSync(path.join(at('--outdir'),'index.js'),'built fixture'); fs.writeFileSync(path.join(at('--outdir'),'module.wasm'),'built wasm'); }
if(args[0]==='d1' && args[1]==='export') fs.writeFileSync(at('--output'),process.env.TOOLING_EMPTY_BACKUP ? '' : 'CREATE TABLE backup(id INTEGER);\n');
`}`,
  );
  await chmod(join(fixture, "node_modules/.bin/wrangler"), 0o755);
  // JSONC parsing in the fixture CLI must use Bun, not a hand-rolled comment stripper.
  let fake = await readFile(
    join(fixture, "node_modules/.bin/wrangler"),
    "utf8",
  );
  fake = fake
    .replace(`#!${process.execPath}`, `#!${bun}`)
    .replace(
      "JSON.parse(fs.readFileSync(at('--config'),'utf8').replace(/\\/\\/[^\\n]*/g, ''))",
      "Bun.JSONC.parse(fs.readFileSync(at('--config'),'utf8'))",
    );
  await put("node_modules/.bin/wrangler", fake);

  await check(
    "sample configuration works locally; split deployment targets are rejected before commands",
    async () => {
      await run("preflight.ts");
      await run("preflight.ts", ["--production"], {
        error: /HTTPS production origins/,
      });
      await run("preflight.ts", ["--target"], { error: /Usage/ });
      await run("setup-local.ts", ["--remote"], { error: /Only --local/ });
      for (const old of ["api", "worker", "web", "user", "admin"])
        await run("deploy-cloud.ts", [old], { error: /Usage/ });
      assert.equal((await commands()).length, 0);
    },
  );
  await put("apps/api/wrangler.jsonc", prod);
  await record();
  await check(
    "manifest checks source additions, output changes and exact production bindings",
    async () => {
      await run("preflight.ts", ["--production"]);
      for (const critical of [
        "admin/index.html",
        "404.html",
        ".assetsignore",
      ]) {
        const html = await readFile(
          join(fixture, "apps/web/dist", critical),
          "utf8",
        );
        await rm(join(fixture, "apps/web/dist", critical));
        await record();
        const error = new RegExp(
          "Missing assets runtime artifact " + critical.replaceAll(".", "\\."),
        );
        await run("preflight.ts", ["--production"], { error });
        await clearLog();
        await run("deploy-cloud.ts", ["--dry-run"], { error });
        assert.equal(
          (await commands()).length,
          0,
          "Incomplete unified Worker fails before Wrangler",
        );
        await put("apps/web/dist/" + critical, html);
        await record();
      }
      await put("apps/api/src/new.ts", "new source");
      await run("preflight.ts", ["--production"], {
        error: /Release sources\/configuration changed/,
      });
      await rm(join(fixture, "apps/api/src/new.ts"));
      const original = await readFile(
        join(fixture, "build/worker/index.js"),
        "utf8",
      );
      await put("build/worker/index.js", "tampered");
      await run("preflight.ts", ["--production"], {
        error: /worker artifacts changed/,
      });
      await put("build/worker/index.js", original);
      for (const bad of [
        "https://panel.valid-domain.dev/path",
        "https://user:pass@panel.valid-domain.dev",
        "https://127.0.0.1",
        "https://panel.valid-domain.dev:8443",
      ]) {
        await put("apps/api/wrangler.jsonc", {
          ...prod,
          vars: { ...prod.vars, APP_URL: bad },
        });
        await run("preflight.ts", ["--production"], {
          error: /HTTPS production origins/,
        });
      }
      await put("apps/api/wrangler.jsonc", {
        ...prod,
        d1_databases: [{ ...prod.d1_databases[0], database_id: "invalid" }],
      });
      await run("preflight.ts", ["--production"], {
        error: /database_id UUID/,
      });
      await put("apps/api/wrangler.jsonc", prod);
      await put("apps/api/wrangler.jsonc", {
        ...prod,
        assets: { ...prod.assets, binding: "WRONG" },
      });
      await run("preflight.ts", [], { error: /Worker assets/ });
      await put("apps/api/wrangler.jsonc", {
        ...prod,
        assets: { ...prod.assets, run_worker_first: ["/admin"] },
      });
      await run("preflight.ts", [], { error: /Worker assets/ });
      await put("apps/api/wrangler.jsonc", {
        ...prod,
        vars: { ...prod.vars, API_URL: "https://other.valid-domain.dev" },
      });
      await run("preflight.ts", ["--production"], {
        error: /same Worker origin/,
      });
      await run("deploy-cloud.ts", ["--dry-run"], {
        error: /sources\/configuration changed/,
      });
      await put("apps/api/wrangler.jsonc", prod);
      await run("preflight.ts", ["--production"]);
    },
  );
  await check(
    "subscription prefix rejects reserved paths and requires matching Worker routes",
    async () => {
      for (const prefix of [
        "",
        "/s",
        "S",
        "s/t",
        "api",
        "admin",
        "assets",
        "subscription",
        "s?x",
        "a".repeat(33),
      ]) {
        await put("apps/api/wrangler.jsonc", {
          ...prod,
          vars: { ...prod.vars, SUBSCRIBE_PATH: prefix },
        });
        await run("preflight.ts", [], { error: /SUBSCRIBE_PATH/ });
      }
      const custom = {
        ...prod,
        vars: { ...prod.vars, SUBSCRIBE_PATH: "feed" },
      };
      await put("apps/api/wrangler.jsonc", custom);
      await run("preflight.ts", [], { error: /Worker assets/ });
      custom.assets = {
        ...prod.assets,
        run_worker_first: ["/api", "/api/*", "/admin", "/feed", "/feed/*"],
      };
      await put("apps/api/wrangler.jsonc", custom);
      await run("preflight.ts");
      await put("apps/api/wrangler.jsonc", prod);
    },
  );
  await check(
    "secret dotfiles are excluded from manifests and output",
    async () => {
      await put("apps/api/.dev.vars", "NODE_TOKEN=fixture-private-marker\n");
      await put("apps/user-web/.env.production", "fixture-private-marker");
      const output = await run("preflight.ts");
      assert.ok(!output.includes("fixture-private-marker"));
      await run("preflight.ts", ["--production"], {
        error: /frontend dotenv files/,
      });
      const manifest = await json("build/release.json");
      assert.ok(
        !Object.keys(manifest.source).some((path) =>
          /\.env|\.dev.vars/.test(path),
        ),
      );
      await rm(join(fixture, "apps/user-web/.env.production"));
    },
  );
  await check(
    "frozen Worker and assets dry-run occurs once and a failure cannot write remotely",
    async () => {
      await clearLog();
      await run("deploy-cloud.ts", ["--dry-run"]);
      const calls = await commands();
      assert.equal(calls.length, 1);
      const call = calls[0];
      assert.ok(call.args.includes("--dry-run"));
      assert.ok(call.args.includes("--no-bundle"));
      assert.equal(call.config.main, "worker/index.js");
      assert.equal(call.config.assets.directory, "assets");
      assert.equal(call.config.assets.binding, "ASSETS");
      await assert.rejects(
        stat(dirname(call.args[call.args.indexOf("--config") + 1])),
        { code: "ENOENT" },
      );
      await clearLog();
      await run("deploy-cloud.ts", ["--dry-run"], {
        env: { TOOLING_FAIL_DRY_RUN: "1" },
        error: /dry-run failure/,
      });
      assert.equal((await commands()).length, 1);
    },
  );
  await check(
    "obsolete Pages output is rejected and static resource drift invalidates the combined release",
    async () => {
      await put("apps/web/dist/_routes.json", "obsolete");
      await record();
      await clearLog();
      await run("deploy-cloud.ts", ["--dry-run"], {
        error: /Obsolete Pages runtime/,
      });
      assert.equal((await commands()).length, 0);
      await rm(join(fixture, "apps/web/dist/_routes.json"));
      await record();
      const before = await readFile(
        join(fixture, "apps/web/dist/admin/index.html"),
        "utf8",
      );
      await put("apps/web/dist/admin/index.html", "changed admin");
      await run("deploy-cloud.ts", ["--dry-run"], {
        error: /assets artifacts changed/,
      });
      await put("apps/web/dist/admin/index.html", before);
    },
  );
  await check(
    "failed Worker build preserves the previous working bundle",
    async () => {
      const before = await readFile(
        join(fixture, "build/worker/index.js"),
        "utf8",
      );
      await run("check-bundle.ts", [], {
        env: { TOOLING_FAIL_DRY_RUN: "1" },
        error: /dry-run failure/,
      });
      assert.equal(
        await readFile(join(fixture, "build/worker/index.js"), "utf8"),
        before,
      );
      assert.ok(
        !(await readdir(join(fixture, "build"))).some((name) =>
          name.startsWith("worker-stage-"),
        ),
      );
      await run("check-bundle.ts");
      assert.equal(
        await readFile(join(fixture, "build/worker/index.js"), "utf8"),
        "built fixture",
      );
      await run("preflight.ts", ["--production"], {
        error: /worker artifacts changed/,
      });
    },
  );
  await check(
    "local setup validates schema, preserves secrets and honors isolated persistence",
    async () => {
      await clearLog();
      await run("setup-local.ts", ["--persist-to", join(temp, "d1-local")]);
      const [call] = await commands();
      assert.ok(call.args.includes("--local"));
      assert.equal(
        call.args[call.args.indexOf("--persist-to") + 1],
        join(temp, "d1-local"),
      );
      assert.equal(
        await readFile(join(fixture, "apps/api/.dev.vars"), "utf8"),
        "NODE_TOKEN=fixture-private-marker\n",
      );
      await rm(join(fixture, "apps/api/.dev.vars"));
      await run("setup-local.ts");
      assert.equal(
        (await stat(join(fixture, "apps/api/.dev.vars"))).mode & 0o777,
        0o600,
      );
      assert.match(
        await readFile(join(fixture, "apps/api/.dev.vars"), "utf8"),
        /NODE_TOKEN=[0-9a-f]{64}/,
      );
      const schema = await readFile(
        join(fixture, "packages/database/schema.sql"),
        "utf8",
      );
      await put("packages/database/schema.sql", "stale");
      await clearLog();
      await run("setup-local.ts", [], { error: /schema.sql differs/ });
      assert.equal((await commands()).length, 0);
      await put("packages/database/schema.sql", schema);
    },
  );
  await check(
    "administrator CLI validates clean checkouts and removes credentials from child environment",
    async () => {
      await run("create-admin.ts", [], { error: /Choose --local or --remote/ });
      const adminEnv = {
        XBOARD_ADMIN_EMAIL: "fixture@example.test",
        XBOARD_ADMIN_PASSWORD: "fixture-long-password",
      };
      await run("create-admin.ts", ["--local"], {
        env: adminEnv,
        error: /Compile password hashing first/,
      });
      await cp(
        join(root, "packages/wasm/generated"),
        join(fixture, "packages/wasm/generated"),
        { recursive: true },
      );
      await clearLog();
      const output = await run(
        "create-admin.ts",
        ["--local", "--persist-to", join(temp, "admin-db")],
        { env: adminEnv },
      );
      assert.ok(!output.includes(adminEnv.XBOARD_ADMIN_PASSWORD));
      const [call] = await commands();
      assert.equal(call.adminEnv, false);
      assert.equal(call.emailEnv, false);
      assert.equal(call.fileMode, 0o600);
      assert.match(call.sql, /\$argon2id\$/);
      assert.ok(!call.sql.includes(adminEnv.XBOARD_ADMIN_PASSWORD));
      await assert.rejects(stat(call.args[call.args.indexOf("--file") + 1]), {
        code: "ENOENT",
      });
    },
  );
  await check(
    "backup requires an explicit scope and never overwrites previous exports",
    async () => {
      await run("backup.ts", ["--out", join(temp, "backup.sql")], {
        error: /Choose --local or --remote/,
      });
      await run(
        "backup.ts",
        ["--remote", "--persist-to", temp, "--out", join(temp, "bad.sql")],
        { error: /Only --local/ },
      );
      const destination = join(temp, "backups", "database.sql");
      await run("backup.ts", ["--local", "--out", destination]);
      const data = await readFile(destination);
      const metadata = JSON.parse(
        await readFile(`${destination}.json`, "utf8"),
      );
      assert.equal(
        metadata.sha256,
        createHash("sha256").update(data).digest("hex"),
      );
      assert.equal(metadata.scope, "local");
      assert.equal(metadata.format, "xboard-d1-tables-data-schema-v1");
      assert.equal((await stat(destination)).mode & 0o777, 0o600);
      assert.equal((await stat(`${destination}.json`)).mode & 0o777, 0o600);
      await run("backup.ts", ["--local", "--out", destination], {
        error: /EEXIST/,
      });
      assert.deepEqual(await readFile(destination), data);
      await run("backup.ts", ["--local", "--out", join(temp, "empty.sql")], {
        env: { TOOLING_EMPTY_BACKUP: "1" },
        error: /empty backup/,
      });
      await assert.rejects(stat(join(temp, "empty.sql")), { code: "ENOENT" });
    },
  );
  await check(
    "WASM freshness uses source and artifact hashes from any working directory",
    async () => {
      await writeFile(
        join(temp, "bin/wasm-pack"),
        `#!${process.execPath}\nconst fs=require('node:fs'),p=require('node:path'),args=process.argv.slice(2),out=args[args.indexOf('--out-dir')+1];fs.mkdirSync(out,{recursive:true});fs.writeFileSync(p.join(out,'xboard_wasm_bg.wasm'),'fixture wasm');fs.writeFileSync(p.join(out,'xboard_wasm.js'),'export const fixture=1;');\n`,
        { mode: 0o755 },
      );
      await run("build-wasm.ts");
      await put(
        "scripts/check-wasm-fixture.ts",
        'import {wasmIsCurrent} from "./artifacts"; if (!(await wasmIsCurrent())) throw new Error("wasm stale");\n',
      );
      await run("check-wasm-fixture.ts");
      const rust = await readFile(
        join(fixture, "crates/demo/src/lib.rs"),
        "utf8",
      );
      await put("crates/demo/src/lib.rs", rust + "// change\n");
      await run("check-wasm-fixture.ts", [], { error: /wasm stale/ });
      await put("crates/demo/src/lib.rs", rust);
      await run("check-wasm-fixture.ts");
      await put("packages/wasm/generated/xboard_wasm_bg.wasm", "changed");
      await run("check-wasm-fixture.ts", [], { error: /wasm stale/ });
    },
  );
  await check(
    "backup SQL parser preserves quoted text, chunk boundaries and deleted ID sequences",
    async () => {
      await put(
        "scripts/backup-parser-fixture.ts",
        `
import assert from 'node:assert/strict';
import {Database} from 'bun:sqlite';
import {readFile,writeFile} from 'node:fs/promises';
import {normalizeExport,sqlStatements} from './backup-sql';
const text="'quoted'; -- comment\\r\\n/* block */ END; 中文"+'x'.repeat(65531)+"'tail";
const escaped=text.replaceAll("'", "''");
const raw=process.env.TOOLING_FIXTURE+'/dump.raw.sql', output=process.env.TOOLING_FIXTURE+'/dump.sql';
await writeFile(raw,"-- dump header\\r\\nPRAGMA foreign_keys=OFF; BEGIN TRANSACTION; CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT,body TEXT); INSERT INTO t VALUES(1,'"+escaped+"'); CREATE TABLE audit(value TEXT); CREATE TRIGGER apply AFTER INSERT ON t BEGIN\\r\\n-- internal schema comment; END;\\r\\n/* keep BEGIN CASE END; verbatim */ INSERT INTO audit VALUES(CASE WHEN NEW.id>1 THEN 'END;' ELSE 'BEGIN;' END); END; DELETE FROM sqlite_sequence; INSERT INTO sqlite_sequence(name,seq) VALUES('t',9); COMMIT;");
await normalizeExport(raw,output);
const sql=await readFile(output,'utf8'),db=new Database(':memory:');db.exec(sql);
assert.ok(sql.includes('-- internal schema comment; END;\\r\\n'));
assert.ok(sql.includes('/* keep BEGIN CASE END; verbatim */'));
assert.ok(!sql.includes('-- dump header'));
assert.equal(db.query('SELECT body FROM t').get().body,text);
assert.equal(db.query('SELECT COUNT(*) AS count FROM audit').get().count,0);
db.exec("INSERT INTO t(body) VALUES('new');");assert.equal(db.query("SELECT id FROM t WHERE body='new'").get().id,10);assert.equal(db.query('SELECT value FROM audit').get().value,'END;');db.close();
const fragments=[];for await(const fragment of sqlStatements(output)) fragments.push(fragment);
assert.equal(fragments.length,7);
assert.ok(sql.indexOf('CREATE TABLE audit')<sql.indexOf('INSERT INTO t'));
assert.ok(sql.indexOf('INSERT INTO t')<sql.indexOf('CREATE TRIGGER'));
`,
      );
      await run("backup-parser-fixture.ts");
    },
  );
  await check(
    "development process cleanup terminates launcher descendants",
    async () => {
      await put(
        "scripts/process-fixture.ts",
        `import {startGroup,stopGroups} from './processes'; import {readFile} from 'node:fs/promises'; const group=startGroup([${JSON.stringify(process.execPath)},'-e',${JSON.stringify("const{spawn}=require('node:child_process'),fs=require('node:fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.env.TOOLING_FIXTURE+'/descendant.pid',String(child.pid));setInterval(()=>{},1000);")}]); for(let i=0;i<100;i++){try{await readFile(${JSON.stringify(join(fixture, "descendant.pid"))});break;}catch{await Bun.sleep(10);}} await stopGroups([group]);\n`,
      );
      await run("process-fixture.ts");
      const pid = Number(
        await readFile(join(fixture, "descendant.pid"), "utf8"),
      );
      let alive = true;
      for (let i = 0; i < 50; i++) {
        try {
          process.kill(pid, 0);
          // An orphan zombie cannot hold ports and has already been terminated.
          const processStat = await readFile(`/proc/${pid}/stat`, "utf8").catch(
            () => "",
          );
          if (processStat.includes(") Z ")) {
            alive = false;
            break;
          }
        } catch {
          alive = false;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(alive, false, `descendant ${pid} survived group cleanup`);
    },
  );
  await check(
    "real bun run survives expected child failures and isolated process-group cleanup, then continues the command chain",
    async () => {
      await put(
        "scripts/process-chain-fixture.ts",
        `import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {run} from './common';
import {startGroup,stopGroups} from './processes';
const fixture=process.env.TOOLING_FIXTURE!;
let termSignals=0;
const onTerm=()=>{termSignals++;};
process.on('SIGTERM',onTerm);
try {
  await assert.rejects(()=>run([${JSON.stringify(bun)},'-e','process.exit(9)']),(error:Error)=>error.message.endsWith('failed (exit 9)'));
  const descendant=${JSON.stringify("const{spawn}=require('node:child_process'),fs=require('node:fs');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.env.TOOLING_FIXTURE+'/chain-descendant.pid',String(child.pid));setInterval(()=>{},1000);")};
  const group=startGroup([${JSON.stringify(process.execPath)},'-e',descendant]);
  try {
    const readGroup=async(pid:number)=>{const raw=await readFile('/proc/'+pid+'/stat','utf8');return Number(raw.slice(raw.lastIndexOf(')')+2).split(' ')[2]);};
    if(process.platform==='linux'){
      const childGroup=await readGroup(group.child.pid!);
      assert.equal(childGroup,group.child.pid,'launcher must lead its own isolated group');
      assert.notEqual(childGroup,await readGroup(process.pid),'cleanup must not target the running build');
    }
    for(let i=0;i<200;i++){try{await readFile(fixture+'/chain-descendant.pid');break;}catch{await Bun.sleep(10);}}
  }finally{await stopGroups([group]);}
  await Bun.sleep(50);
  assert.equal(termSignals,0,'group cleanup must not signal its parent');
  await writeFile(fixture+'/chain-cleanup.complete','yes');
}finally{process.off('SIGTERM',onTerm);}
`,
      );
      await put(
        "scripts/process-failure-fixture.ts",
        `import {run} from './common';await run([${JSON.stringify(bun)},'-e','process.exit(9)']);\n`,
      );
      await put(
        "scripts/process-expected-failure.cjs",
        `const assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const result=spawnSync(${JSON.stringify(bun)},['scripts/process-failure-fixture.ts'],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
assert.equal(result.status,1,result.stdout+result.stderr);assert.equal(result.signal,null);
assert.ok(result.stderr.includes('failed (exit 9)'),result.stderr);\n`,
      );
      await put(
        "scripts/process-chain-next.cjs",
        "require('node:fs').writeFileSync(process.env.TOOLING_FIXTURE+'/chain-next.complete','yes');\n",
      );
      const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
      await put("package.json", {
        type: "module",
        scripts: {
          "process-chain": `${shellQuote(process.execPath)} scripts/process-expected-failure.cjs && ${shellQuote(bun)} scripts/process-chain-fixture.ts && ${shellQuote(process.execPath)} scripts/process-chain-next.cjs`,
        },
      });
      // The test supervisor stays outside the group it checks. Even a regression
      // that targets an ancestor cannot reach the maintainer's shell or other tests.
      const child = spawn(bun, ["run", "process-chain"], {
        cwd: fixture,
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      if (process.platform === "linux") {
        const raw = await readFile(`/proc/${child.pid}/stat`, "utf8");
        assert.equal(
          Number(raw.slice(raw.lastIndexOf(")") + 2).split(" ")[2]),
          child.pid,
        );
      }
      const result = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          // This pid was created detached above. Never target the caller's group.
          try {
            if (process.platform === "win32") child.kill("SIGKILL");
            else process.kill(-child.pid, "SIGKILL");
          } catch (error) {
            if (error.code !== "ESRCH") reject(error);
          }
          reject(new Error("isolated bun run timed out: " + output));
        }, 20000);
        child.once("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.once("close", (code, signal) => {
          clearTimeout(timeout);
          resolve({ code, signal });
        });
      });
      assert.deepEqual(result, { code: 0, signal: null }, output);
      assert.equal(
        await readFile(join(fixture, "chain-cleanup.complete"), "utf8"),
        "yes",
      );
      assert.equal(
        await readFile(join(fixture, "chain-next.complete"), "utf8"),
        "yes",
      );
    },
  );
  console.log(
    `Tooling regression passed: ${count} isolated scenarios; no live cloud operations.`,
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
