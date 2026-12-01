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
import { CloudResources } from "../scripts/cloud-resources";

const root = resolve(import.meta.dir, "..");
const temporary = await mkdtemp(join(tmpdir(), "xboard-cloud-test-"));
const fixture = join(temporary, "checkout"),
  log = join(temporary, "events.jsonl"),
  state = join(temporary, "cloud.json");
const token = "isolated-token-never-log",
  account = "a".repeat(32);
const environment = {
  ...process.env,
  CLOUDFLARE_ACCOUNT_ID: account,
  CLOUDFLARE_API_TOKEN: token,
  CLOUD_TEST_LOG: log,
  CLOUD_TEST_STATE: state,
  WRANGLER_SEND_METRICS: "false",
};
delete environment.WORKERS_CI_BRANCH;
delete environment.WRANGLER_CI_OVERRIDE_NAME;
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
  assert.ok(!output.includes(token));
  if (pattern) {
    assert.notEqual(code, 0, output);
    assert.match(output, pattern);
  } else assert.equal(code, 0, output);
  return output;
}
async function deploy(
  flags: string[] = [],
  overrides: Record<string, string> = {},
  error?: RegExp,
) {
  return execute(
    [
      "--preload",
      join(temporary, "mock-cloud.ts"),
      "scripts/deploy-cloud.ts",
      ...flags,
    ],
    overrides,
    error,
  );
}
async function events(): Promise<
  {
    type: string;
    method?: string;
    path?: string;
    args?: string[];
    config?: any;
  }[]
> {
  const text = await readFile(log, "utf8").catch(() => "");
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}
async function check(name: string, fn: () => Promise<void>) {
  await writeFile(log, "");
  await fn();
  count++;
  console.log("✓ " + name);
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
  for (const target of ["api"])
    await cp(
      join(root, "apps", target, "wrangler.jsonc"),
      join(fixture, "apps", target, "wrangler.jsonc"),
    );
  await writeFile(join(fixture, "apps/api/src/index.ts"), "export default {};");
  await writeFile(
    join(fixture, "build/worker/index.js"),
    "export default {fetch:()=>new Response('fixture')};",
  );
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
    "CREATE TABLE fixture(id INTEGER);",
  );
  await writeFile(
    join(fixture, "scripts/record-fixture.ts"),
    'import {recordRelease,sourceDigests} from "./artifacts";await recordRelease(await sourceDigests());',
  );
  await writeFile(
    join(temporary, "mock-cloud.ts"),
    String.raw`
import fs from 'node:fs';
const filename=process.env.CLOUD_TEST_STATE!;
const state=fs.existsSync(filename)?JSON.parse(fs.readFileSync(filename,'utf8')):{db:[],kv:[]};
const save=()=>fs.writeFileSync(filename,JSON.stringify(state));
const ok=(result:any)=>Response.json({success:true,result});
const error=(status=403)=>Response.json({success:false,errors:[{code:10000,message:'private-provider-body'}]}, {status});
globalThis.fetch=async(url:any,init:any={})=>{
 const parsed=new URL(String(url));
 if(parsed.origin!=='https://api.cloudflare.com')throw new Error('network escape');
 if(init.headers.Authorization!=='Bearer '+process.env.CLOUDFLARE_API_TOKEN)throw new Error('missing token');
 const path=parsed.pathname.replace('/client/v4/accounts/'+process.env.CLOUDFLARE_ACCOUNT_ID,''),method=init.method??'GET';
 const body=init.body?JSON.parse(init.body):{};
 fs.appendFileSync(process.env.CLOUD_TEST_LOG!,JSON.stringify({type:'cloud',method,path})+'\n');
 if(process.env.CLOUD_TEST_DENIED)return error();
 if(path==='/workers/subdomain')return ok({subdomain:'fixture-team'});
 if(path==='/d1/database'){
   if(method==='GET')return ok(state.db);
   const db={uuid:'8f82e6a2-39e7-4d77-a2dc-9cdf98a8be44',name:body.name};state.db.push(db);save();
   if(process.env.CLOUD_TEST_LOST_CREATE)throw new Error('lost response');return ok(db);
 }
 if(path.startsWith('/d1/database/'))return ok(state.db.find((r:any)=>r.uuid===path.split('/').at(-1)));
 if(path==='/storage/kv/namespaces'){
   if(method==='GET')return ok(process.env.CLOUD_TEST_AMBIGUOUS_KV?[{id:'1'.repeat(32),title:'xboard-api-CACHE'},{id:'2'.repeat(32),title:'xboard-api-CACHE'}]:state.kv);
   const ns={id:'c'.repeat(32),title:body.title};state.kv.push(ns);save();return ok(ns);
 }
 throw new Error('unexpected mocked path '+path);
};
`,
  );
  await writeFile(
    join(fixture, "node_modules/.bin/wrangler"),
    `#!${process.execPath}\n` +
      String.raw`
import fs from 'node:fs';import path from 'node:path';
const args=process.argv.slice(2),i=args.indexOf('--config');
const config=JSON.parse(fs.readFileSync(i>=0?args[i+1]:path.join(process.cwd(),'wrangler.json'),'utf8'));
fs.appendFileSync(process.env.CLOUD_TEST_LOG,JSON.stringify({type:'wrangler',args,config})+'\n');
if(process.env.CLOUD_TEST_FAIL_DRY && args.includes('--dry-run'))process.exit(2);
if(config.assets?.binding!=='ASSETS'||!fs.existsSync(path.resolve(path.dirname(args[i+1]),config.assets.directory,'admin/index.html')))throw new Error('missing frozen static assets');
if(process.env.CLOUD_TEST_FAIL_WORKER && args[0]==='deploy' && !args.includes('--dry-run'))process.exit(3);
`,
  );
  await chmod(join(fixture, "node_modules/.bin/wrangler"), 0o755);
  await execute(["scripts/record-fixture.ts"]);
  await check(
    "offline dry-run validates frozen modules without credentials or cloud requests",
    async () => {
      await deploy(["--dry-run"], {
        CLOUDFLARE_ACCOUNT_ID: "",
        CLOUDFLARE_API_TOKEN: "",
      });
      assert.deepEqual(
        (await events()).map((e) => e.type),
        ["wrangler"],
      );
    },
  );
  await check(
    "failed local validation and preview branch cannot mutate cloud state",
    async () => {
      await deploy([], { CLOUD_TEST_FAIL_DRY: "1" }, /local validation/);
      assert.ok(!(await events()).some((e) => e.type === "cloud"));
      await deploy([], { WORKERS_CI_BRANCH: "feature" }, /production only/);
      await deploy(
        [],
        { WRANGLER_CI_OVERRIDE_NAME: "different" },
        /connected Worker name/,
      );
    },
  );
  await check(
    "first deployment reconciles lost create response, provisions D1/KV and publishes one Worker with both frontends",
    async () => {
      await deploy([], { CLOUD_TEST_LOST_CREATE: "1" });
      const rows = await events(),
        cli = rows.filter((e) => e.type === "wrangler");
      assert.equal(rows[0]?.type, "wrangler");
      assert.deepEqual(
        cli.map((e) => e.args?.slice(0, 2)),
        [
          ["deploy", "--dry-run"],
          ["deploy", "--dry-run"],
          ["d1", "migrations"],
          ["deploy", "--no-bundle"],
        ],
      );
      const runtime = cli[3]!.config;
      assert.equal(
        runtime.d1_databases[0].database_id,
        "8f82e6a2-39e7-4d77-a2dc-9cdf98a8be44",
      );
      assert.equal(
        runtime.vars.APP_URL,
        "https://xboard-api.fixture-team.workers.dev",
      );
      assert.equal(
        runtime.vars.API_URL,
        "https://xboard-api.fixture-team.workers.dev",
      );
      assert.equal(
        runtime.vars.ALLOWED_ORIGINS,
        "https://xboard-api.fixture-team.workers.dev",
      );
      assert.equal(cli[3]!.config.assets.directory, "assets");
      assert.equal(cli[3]!.config.assets.binding, "ASSETS");
      assert.equal(
        cli.filter(
          (e) => e.args?.[0] === "deploy" && !e.args.includes("--dry-run"),
        ).length,
        1,
      );
      assert.ok(
        !rows.some(
          (e) => e.path?.startsWith("/pages/") || e.args?.[0] === "pages",
        ),
      );
      const result = JSON.parse(
        await readFile(join(fixture, "build/deployment.json"), "utf8"),
      );
      assert.equal(result.status, "deployed");
      assert.equal(result.user, "https://xboard-api.fixture-team.workers.dev");
      assert.equal(
        result.admin,
        "https://xboard-api.fixture-team.workers.dev/admin/",
      );
      assert.deepEqual(result.worker, {
        name: "xboard-api",
        url: "https://xboard-api.fixture-team.workers.dev",
      });
      assert.equal(result.pages, undefined);
      assert.ok(!JSON.stringify(result).includes(token));
    },
  );
  await check(
    "repeat deployment reuses resources and failed Worker upload can recover",
    async () => {
      await deploy();
      assert.ok(
        !(await events()).some(
          (e) => e.type === "cloud" && e.method === "POST",
        ),
      );
      await deploy([], { CLOUD_TEST_FAIL_WORKER: "1" }, /Worker deployment/);
      assert.equal(
        JSON.parse(
          await readFile(join(fixture, "build/deployment.json"), "utf8"),
        ).status,
        "prepared",
      );
      await deploy();
    },
  );
  await check(
    "ambiguous KV names and permission failures never reach migrations",
    async () => {
      await deploy([], { CLOUD_TEST_AMBIGUOUS_KV: "1" }, /Ambiguous KV/);
      await deploy([], { CLOUD_TEST_DENIED: "1" }, /HTTP 403/);
      assert.ok(
        !(await events()).some(
          (e) => e.type === "wrangler" && e.args?.[0] === "d1",
        ),
      );
    },
  );
  await check(
    "split frontend/API origins are refused before cloud access",
    async () => {
      const path = join(fixture, "apps/api/wrangler.jsonc");
      const before = await readFile(path, "utf8");
      const value = Bun.JSONC.parse(before);
      value.vars.APP_URL = "https://panel.valid-domain.dev";
      value.vars.API_URL = "https://api.valid-domain.dev";
      await writeFile(path, JSON.stringify(value));
      await execute(["scripts/record-fixture.ts"]);
      await deploy([], {}, /same Worker origin/);
      assert.deepEqual(await events(), []);
      await writeFile(path, before);
      await execute(["scripts/record-fixture.ts"]);
    },
  );
  await check(
    "source or artifact drift blocks deployment before cloud access",
    async () => {
      await writeFile(join(fixture, "build/worker/index.js"), "changed");
      await deploy([], {}, /artifacts changed/);
      assert.deepEqual(await events(), []);
    },
  );
  await check(
    "resource discovery consumes all pages and rejects duplicate names",
    async () => {
      let pages = 0;
      const client = new CloudResources(account, token, (async (
        url: unknown,
      ) => {
        pages++;
        const page = new URL(String(url)).searchParams.get("page");
        return Response.json({
          success: true,
          result:
            page === "1"
              ? Array.from({ length: 100 }, (_, i) => ({
                  id: "irrelevant" + i,
                  title: "else",
                }))
              : [{ id: "f".repeat(32), title: "target" }],
        });
      }) as typeof fetch);
      assert.equal(await client.namespace("target"), "f".repeat(32));
      assert.equal(pages, 2);
    },
  );
  console.log(
    `Cloud deployment regression passed: ${count} isolated scenarios; no Cloudflare requests or writes.`,
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
