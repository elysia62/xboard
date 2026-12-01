import assert from "node:assert/strict";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const temporary = await mkdtemp(join(tmpdir(), "xboard-cloud-test-"));
const fixture = join(temporary, "checkout"),
  log = join(temporary, "events.jsonl"),
  state = join(temporary, "cloud.json");
const databaseId = "8f82e6a2-39e7-4d77-a2dc-9cdf98a8be44";
const workerSource = "export default {fetch:()=>new Response('fixture')};";
const migrationSource = "CREATE TABLE fixture(id INTEGER);";
const environment: Record<string, string | undefined> = {
  ...process.env,
  WORKERS_CI_BRANCH: "main",
  WRANGLER_CI_OVERRIDE_NAME: "xboard",
  CLOUD_TEST_LOG: log,
  CLOUD_TEST_STATE: state,
  WRANGLER_SEND_METRICS: "false",
};
for (const key of [
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_EMAIL",
  "CF_ACCOUNT_ID",
  "CF_API_TOKEN",
  "CF_API_KEY",
  "CF_EMAIL",
])
  delete environment[key];
let count = 0;
async function execute(
  args: string[],
  overrides: Record<string, string> = {},
  pattern?: RegExp,
) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: fixture,
    env: { ...environment, ...overrides },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const output = stdout + stderr;
  assert.ok(
    !output.includes("private-provider-body"),
    "Captured discovery errors must not be echoed",
  );
  if (pattern) {
    assert.notEqual(code, 0, output);
    assert.match(output, pattern);
  } else assert.equal(code, 0, output);
  return output;
}
function deploy(
  flags: string[] = [],
  overrides: Record<string, string> = {},
  error?: RegExp,
) {
  return execute(
    [
      "--preload",
      join(temporary, "no-network.ts"),
      "scripts/deploy-cloud.ts",
      ...flags,
    ],
    overrides,
    error,
  );
}
interface Event {
  args: string[];
  config: any;
  path: string;
  worker: string;
  asset: string;
  migration: string;
}
async function events(): Promise<Event[]> {
  return (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((row) => JSON.parse(row));
}
async function remote() {
  return JSON.parse(await readFile(state, "utf8"));
}
async function check(name: string, fn: () => Promise<void>) {
  await writeFile(log, "");
  await writeFile(
    state,
    JSON.stringify({ db: [], kv: [], migrations: 0, uploads: 0 }),
  );
  await rm(join(fixture, "build/deployment.json"), { force: true });
  await fn();
  count++;
  console.log("✓ " + name);
}
function isUpload(event: Event) {
  return event.args[0] === "deploy" && !event.args.includes("--dry-run");
}
function isMigration(event: Event) {
  return event.args[0] === "d1" && event.args[1] === "migrations";
}
async function noMigrationOrUpload() {
  assert.ok(
    !(await events()).some((event) => isUpload(event) || isMigration(event)),
  );
}
async function withConfig(
  change: (value: any) => void,
  fn: () => Promise<void>,
) {
  const path = join(fixture, "apps/api/wrangler.jsonc"),
    before = await readFile(path, "utf8");
  const config = Bun.JSONC.parse(before);
  change(config);
  try {
    await writeFile(path, JSON.stringify(config));
    await execute(["scripts/record-fixture.ts"]);
    await fn();
  } finally {
    await writeFile(path, before);
    await execute(["scripts/record-fixture.ts"]);
  }
}
async function restoreArtifacts() {
  await writeFile(join(fixture, "build/worker/index.js"), workerSource);
  await writeFile(
    join(fixture, "apps/web/dist/index.html"),
    "fixture index.html",
  );
  await writeFile(
    join(fixture, "packages/database/migrations/0001.sql"),
    migrationSource,
  );
  await execute(["scripts/record-fixture.ts"]);
}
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
  for (const path of [
    "apps/api/src",
    "apps/web/dist/admin",
    "packages/database/migrations",
    "crates",
    "build/worker",
    "node_modules/.bin",
  ])
    await mkdir(join(fixture, path), { recursive: true });
  await cp(
    join(root, "apps/api/wrangler.jsonc"),
    join(fixture, "apps/api/wrangler.jsonc"),
  );
  await writeFile(join(fixture, "apps/api/src/index.ts"), "export default {};");
  await writeFile(join(fixture, "build/worker/index.js"), workerSource);
  await writeFile(
    join(fixture, "build/worker/module.wasm"),
    "fake validated by fake Wrangler",
  );
  for (const path of [
    "index.html",
    "admin/index.html",
    "404.html",
    "_headers",
    ".assetsignore",
  ])
    await writeFile(join(fixture, `apps/web/dist/${path}`), "fixture " + path);
  await writeFile(
    join(fixture, "packages/database/migrations/0001.sql"),
    migrationSource,
  );
  await writeFile(
    join(fixture, "scripts/record-fixture.ts"),
    'import {recordRelease,sourceDigests} from "./artifacts";await recordRelease(await sourceDigests());',
  );
  await writeFile(
    join(temporary, "no-network.ts"),
    'globalThis.fetch = async () => { throw new Error("Direct network access is prohibited in deployment tests"); };',
  );
  await writeFile(
    join(fixture, "node_modules/.bin/wrangler"),
    `#!${process.execPath}\n` +
      String.raw`
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';
globalThis.fetch=async()=>{throw new Error('Direct network access is prohibited');};
const args=process.argv.slice(2),index=args.indexOf('--config');
assert.ok(index>=0,'Every Wrangler call uses the frozen configuration');
const configPath=args[index+1],base=path.dirname(configPath),config=JSON.parse(fs.readFileSync(configPath,'utf8'));
assert.ok(!base.startsWith(process.cwd()+path.sep),'Snapshot is outside the source checkout');
const event={args,config,path:configPath,
 worker:fs.readFileSync(path.resolve(base,config.main),'utf8'),
 asset:fs.readFileSync(path.resolve(base,config.assets.directory,'index.html'),'utf8'),
 migration:fs.readFileSync(path.resolve(base,config.d1_databases[0].migrations_dir,'0001.sql'),'utf8')};
fs.appendFileSync(process.env.CLOUD_TEST_LOG,JSON.stringify(event)+'\n');
const filename=process.env.CLOUD_TEST_STATE,state=JSON.parse(fs.readFileSync(filename,'utf8'));
const save=()=>fs.writeFileSync(filename,JSON.stringify(state));
const fail=()=>{console.error('private-provider-body');process.exit(1);};
assert.equal(config.assets.binding,'ASSETS');
assert.ok(fs.existsSync(path.resolve(base,config.assets.directory,'admin/index.html')));
if(args[0]==='deploy'&&args.includes('--dry-run')){
 if(process.env.CLOUD_TEST_FAIL_DRY)process.exit(2);
 if(process.env.CLOUD_TEST_DRIFT_AFTER_DRY)fs.writeFileSync(path.join(process.cwd(),'build/worker/index.js'),'changed during validation');
 process.exit(0);
}
if(args[0]==='d1'&&args[1]==='list'){
 assert.ok(args.includes('--json'));
 const mode=process.env.CLOUD_TEST_LIST;
 if(mode==='denied'||(mode==='denied-after-create'&&state.db.length))fail();
 if(mode==='invalid-json'){console.log('private-provider-body');process.exit(0);}
 if(mode==='invalid-shape'){console.log(JSON.stringify({success:true,result:state.db}));process.exit(0);}
 if(mode==='invalid-id'||(mode==='invalid-after-create'&&state.db.length)){console.log(JSON.stringify([{name:'xboard',uuid:'private-provider-body'}]));process.exit(0);}
 if(mode==='ambiguous'){console.log(JSON.stringify([{name:'xboard',uuid:'8f82e6a2-39e7-4d77-a2dc-9cdf98a8be44'},{name:'xboard',uuid:'9f82e6a2-39e7-4d77-a2dc-9cdf98a8be44'}]));process.exit(0);}
 console.log(JSON.stringify(state.db));process.exit(0);
}
if(args[0]==='d1'&&args[1]==='create'){
 assert.ok(args.includes('--update-config=false'));
 if(process.env.CLOUD_TEST_CREATE==='denied')fail();
 if(process.env.CLOUD_TEST_CREATE==='missing')process.exit(0);
 state.db.push({name:args[2],uuid:'8f82e6a2-39e7-4d77-a2dc-9cdf98a8be44'});save();
 if(['lost','concurrent'].includes(process.env.CLOUD_TEST_CREATE))fail();
 console.log('Database created');process.exit(0);
}
if(args[0]==='d1'&&args[1]==='migrations'){
 assert.deepEqual(args.slice(0,5),['d1','migrations','apply','DB','--remote']);
 assert.ok(state.db.some(row=>row.uuid===config.d1_databases[0].database_id));
 if(process.env.CLOUD_TEST_FAIL_MIGRATION)process.exit(4);
 state.migrations++;save();
 if(process.env.CLOUD_TEST_MUTATE_SOURCE){
   fs.writeFileSync(path.join(process.cwd(),'build/worker/index.js'),'changed worker');
   fs.writeFileSync(path.join(process.cwd(),'apps/web/dist/index.html'),'changed assets');
   fs.writeFileSync(path.join(process.cwd(),'packages/database/migrations/0001.sql'),'changed migration');
 }
 process.exit(0);
}
if(args[0]==='deploy'){
 assert.ok(args.includes('--no-bundle'));
 const kv=config.kv_namespaces[0];assert.equal(kv.binding,'CACHE');
 // Only a successful Worker deployment gives native Wrangler an existing
 // binding to inherit. An unbound namespace title alone is not a reuse promise.
 let cache=kv.id??state.boundCache;
 if(!cache){cache=(state.kv.length+1).toString(16).padStart(32,'0');state.kv.push({title:config.name+'-cache',id:cache});}
 save();
 if(process.env.CLOUD_TEST_FAIL_WORKER)process.exit(3);
 state.boundCache=cache;state.uploads++;save();console.log('https://'+config.name+'.fixture-team.workers.dev');process.exit(0);
}
throw new Error('Unexpected Wrangler command');
`,
  );
  await chmod(join(fixture, "node_modules/.bin/wrangler"), 0o755);
  await execute(["scripts/record-fixture.ts"]);

  await check(
    "offline dry-run validates frozen artifacts without credentials or cloud commands",
    async () => {
      const output = await deploy(["--dry-run"]);
      assert.match(output, /No cloud requests or writes/);
      assert.deepEqual(
        (await events()).map((event) => event.args.slice(0, 2)),
        [["deploy", "--dry-run"]],
      );
      assert.deepEqual(await remote(), {
        db: [],
        kv: [],
        migrations: 0,
        uploads: 0,
      });
    },
  );
  await check(
    "first main deployment uses Wrangler authentication, creates D1, applies migrations and lets one deploy provision KV",
    async () => {
      const output = await deploy();
      const rows = await events();
      assert.deepEqual(
        rows.map((event) => event.args.slice(0, 2)),
        [
          ["deploy", "--dry-run"],
          ["d1", "list"],
          ["d1", "create"],
          ["d1", "list"],
          ["deploy", "--dry-run"],
          ["d1", "migrations"],
          ["deploy", "--no-bundle"],
        ],
      );
      const runtime = rows.at(-1)!.config;
      assert.equal(runtime.name, "xboard");
      assert.equal(runtime.d1_databases[0].database_id, databaseId);
      assert.deepEqual(runtime.kv_namespaces, [{ binding: "CACHE" }]);
      assert.equal(runtime.account_id, undefined);
      for (const key of ["APP_URL", "API_URL", "ALLOWED_ORIGINS"])
        assert.equal(runtime.vars[key], "");
      assert.match(output, /https:\/\/xboard\.fixture-team\.workers\.dev/);
      assert.equal((await remote()).kv[0].title, "xboard-cache");
      assert.equal((await remote()).uploads, 1);
      const result = JSON.parse(
        await readFile(join(fixture, "build/deployment.json"), "utf8"),
      );
      assert.equal(result.status, "deployed");
      assert.equal(result.database_id, databaseId);
      assert.deepEqual(result.worker, { name: "xboard" });
      for (const key of [
        "account_id",
        "namespace_id",
        "origin",
        "api",
        "user",
        "admin",
      ])
        assert.equal(result[key], undefined);
    },
  );
  await check(
    "repeat deployment reuses D1 and leaves native KV binding resolution to Wrangler",
    async () => {
      await deploy();
      await writeFile(log, "");
      await deploy();
      assert.ok(
        !(await events()).some(
          (event) => event.args[0] === "d1" && event.args[1] === "create",
        ),
      );
      assert.equal((await events()).filter(isUpload).length, 1);
      assert.equal((await remote()).db.length, 1);
      assert.equal((await remote()).kv.length, 1);
      assert.equal((await remote()).uploads, 2);
    },
  );
  for (const mode of ["lost", "concurrent"])
    await check(
      `D1 ${mode} creation response is reconciled by a fresh structured list`,
      async () => {
        await deploy([], { CLOUD_TEST_CREATE: mode });
        assert.equal(
          (await events()).filter((event) => event.args[1] === "list").length,
          2,
        );
        assert.equal((await remote()).uploads, 1);
      },
    );
  for (const [mode, pattern] of [
    ["denied", /D1 discovery failed/],
    ["ambiguous", /Ambiguous D1 database name/],
    ["invalid-json", /invalid JSON/],
    ["invalid-shape", /invalid database list/],
    ["invalid-id", /invalid database list/],
  ] as const)
    await check(`D1 list ${mode} stops before any resource write`, async () => {
      await deploy([], { CLOUD_TEST_LIST: mode }, pattern);
      assert.deepEqual(
        (await events()).map((event) => event.args.slice(0, 2)),
        [
          ["deploy", "--dry-run"],
          ["d1", "list"],
        ],
      );
      await noMigrationOrUpload();
      assert.deepEqual((await remote()).db, []);
    });
  for (const mode of ["denied", "missing"])
    await check(
      `D1 create ${mode} cannot count as success without a confirmed database`,
      async () => {
        await deploy(
          [],
          { CLOUD_TEST_CREATE: mode },
          /D1 creation could not be confirmed/,
        );
        await noMigrationOrUpload();
        assert.deepEqual((await remote()).db, []);
      },
    );
  for (const mode of ["denied-after-create", "invalid-after-create"])
    await check(
      `D1 ${mode} confirmation blocks migrations and upload`,
      async () => {
        await deploy([], { CLOUD_TEST_LIST: mode }, /D1 discovery/);
        await noMigrationOrUpload();
        assert.equal((await remote()).db.length, 1);
      },
    );
  await check(
    "a configured D1 ID is checked against its name before migration",
    async () => {
      await withConfig(
        (config) => {
          config.d1_databases[0].database_id = databaseId;
        },
        async () => {
          const existing = await remote();
          existing.db = [{ name: "xboard", uuid: databaseId }];
          await writeFile(state, JSON.stringify(existing));
          await deploy();
          assert.ok(
            !(await events()).some((event) => event.args[1] === "create"),
          );
          assert.equal((await remote()).uploads, 1);
        },
      );
    },
  );
  for (const mismatch of ["wrong-id", "wrong-name", "missing"])
    await check(
      `configured D1 ${mismatch} is not silently replaced or created`,
      async () => {
        await withConfig(
          (config) => {
            config.d1_databases[0].database_id = databaseId;
          },
          async () => {
            const existing = await remote();
            if (mismatch !== "missing")
              existing.db = [
                {
                  name:
                    mismatch === "wrong-name" ? "another-database" : "xboard",
                  uuid:
                    mismatch === "wrong-id"
                      ? "9f82e6a2-39e7-4d77-a2dc-9cdf98a8be44"
                      : databaseId,
                },
              ];
            await writeFile(state, JSON.stringify(existing));
            await deploy([], {}, /Configured D1 name and ID do not match/);
            await noMigrationOrUpload();
            assert.ok(
              !(await events()).some((event) => event.args[1] === "create"),
            );
          },
        );
      },
    );
  await check(
    "failed migrations never upload a Worker and retry reuses the confirmed D1",
    async () => {
      await deploy(
        [],
        { CLOUD_TEST_FAIL_MIGRATION: "1" },
        /database migrations/,
      );
      assert.ok(!(await events()).some(isUpload));
      assert.equal((await remote()).db.length, 1);
      await writeFile(log, "");
      await deploy();
      assert.ok(!(await events()).some((event) => event.args[1] === "create"));
      assert.equal((await remote()).uploads, 1);
    },
  );
  await check(
    "first Worker upload failure retains D1 and migrations without claiming native KV reuse",
    async () => {
      await deploy([], { CLOUD_TEST_FAIL_WORKER: "1" }, /Worker deployment/);
      assert.equal(
        JSON.parse(
          await readFile(join(fixture, "build/deployment.json"), "utf8"),
        ).status,
        "prepared",
      );
      assert.equal((await events()).filter(isUpload).length, 1);
      assert.equal((await remote()).db.length, 1);
      assert.equal((await remote()).migrations, 1);
      assert.equal((await remote()).uploads, 0);
      assert.equal((await remote()).boundCache, undefined);
    },
  );
  await check(
    "an existing Worker binding survives a failed upload and retry uses one deployment step",
    async () => {
      await deploy();
      const binding = (await remote()).boundCache;
      await writeFile(log, "");
      await deploy([], { CLOUD_TEST_FAIL_WORKER: "1" }, /Worker deployment/);
      assert.equal((await events()).filter(isUpload).length, 1);
      await writeFile(log, "");
      await deploy();
      assert.equal((await events()).filter(isUpload).length, 1);
      assert.equal((await remote()).db.length, 1);
      assert.equal((await remote()).kv.length, 1);
      assert.equal((await remote()).boundCache, binding);
      assert.equal((await remote()).uploads, 2);
    },
  );
  await check(
    "local validation, non-main branch and mismatched connected Worker stop before cloud commands",
    async () => {
      await deploy([], { CLOUD_TEST_FAIL_DRY: "1" }, /local validation/);
      assert.ok(
        (await events()).every((event) => event.args.includes("--dry-run")),
      );
      await writeFile(log, "");
      await deploy(
        [],
        { WORKERS_CI_BRANCH: "feature" },
        /only the main branch/,
      );
      await deploy(
        [],
        { WRANGLER_CI_OVERRIDE_NAME: "different" },
        /connected Worker name/,
      );
      await deploy(["--unknown"], {}, /Usage:/);
      assert.deepEqual(await events(), []);
    },
  );
  await check(
    "invalid or split explicit origins fail locally while an exact custom origin is retained",
    async () => {
      for (const vars of [
        { APP_URL: "http://panel.valid-domain.dev" },
        { API_URL: "https://panel.valid-domain.dev/path" },
        { ALLOWED_ORIGINS: "https://panel.valid-domain.dev," },
        {
          APP_URL: "https://panel.valid-domain.dev",
          API_URL: "https://api.valid-domain.dev",
        },
      ])
        await withConfig(
          (config) => Object.assign(config.vars, vars),
          async () => {
            await deploy([], {}, /Invalid configured|same Worker origin/);
            assert.deepEqual(await events(), []);
          },
        );
      await withConfig(
        (config) =>
          Object.assign(config.vars, {
            APP_URL: "https://panel.valid-domain.dev",
            API_URL: "https://panel.valid-domain.dev",
            ALLOWED_ORIGINS: "https://panel.valid-domain.dev",
          }),
        async () => {
          await deploy();
          const runtime = (await events()).at(-1)!.config;
          assert.equal(runtime.vars.API_URL, "https://panel.valid-domain.dev");
          assert.equal(
            JSON.parse(
              await readFile(join(fixture, "build/deployment.json"), "utf8"),
            ).origin,
            "https://panel.valid-domain.dev",
          );
        },
      );
    },
  );
  await check(
    "source or artifact drift is detected before D1 discovery",
    async () => {
      try {
        await writeFile(join(fixture, "build/worker/index.js"), "changed");
        await deploy([], {}, /artifacts changed/);
        assert.deepEqual(await events(), []);
        await restoreArtifacts();
        await deploy(
          [],
          { CLOUD_TEST_DRIFT_AFTER_DRY: "1" },
          /artifacts changed/,
        );
        assert.ok(
          (await events()).every((event) => event.args.includes("--dry-run")),
        );
      } finally {
        await restoreArtifacts();
      }
    },
  );
  await check(
    "migrations and upload consume the frozen snapshot even if the original checkout changes",
    async () => {
      try {
        await deploy([], { CLOUD_TEST_MUTATE_SOURCE: "1" });
        for (const event of await events()) {
          assert.equal(event.worker, workerSource);
          assert.equal(event.asset, "fixture index.html");
          assert.equal(event.migration, migrationSource);
          assert.ok(!event.path.startsWith(fixture + "/"));
        }
        assert.equal((await remote()).uploads, 1);
      } finally {
        await restoreArtifacts();
      }
    },
  );
  console.log(
    `Cloud deployment regression passed: ${count} isolated Wrangler scenarios; no Cloudflare requests or writes.`,
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
