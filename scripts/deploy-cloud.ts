import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  artifactDigests,
  assertUnchanged,
  directoryDigests,
  outputDirectories,
  verifyRelease,
} from "./artifacts";
import { configurations, productionOrigin } from "./preflight";
import { CloudResources } from "./cloud-resources";
import { isPlaceholder, root, run, writeJson } from "./common";

const args = Bun.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--dry-run"))
  throw new Error("Usage: bun run deploy [--dry-run]");
const dryRun = args[0] === "--dry-run";
const config = await configurations();
await verifyRelease(["worker", "assets"]);
const db = config.api.d1_databases.find((row) => row.binding === "DB")!,
  kv = config.api.kv_namespaces.find((row) => row.binding === "CACHE")!;
if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(db.database_name))
  throw new Error("Invalid D1 database_name");
const vars = config.api.vars;
const hasOrigin = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && !isPlaceholder(value);
for (const key of ["APP_URL", "API_URL"])
  if (hasOrigin(vars[key]) && !productionOrigin(vars[key]))
    throw new Error(`Invalid configured ${key}: use an exact HTTPS origin`);
const suppliedOrigins =
  typeof vars["ALLOWED_ORIGINS"] === "string"
    ? vars["ALLOWED_ORIGINS"].split(",")
    : [];
const customOrigins = suppliedOrigins.filter(hasOrigin);
if (customOrigins.some((v) => !productionOrigin(v)))
  throw new Error("Invalid configured ALLOWED_ORIGINS");
const configuredApp = hasOrigin(vars["APP_URL"]) ? vars["APP_URL"] : undefined;
const configuredApi = hasOrigin(vars["API_URL"]) ? vars["API_URL"] : undefined;
if (configuredApp && configuredApi && configuredApp !== configuredApi)
  throw new Error("APP_URL and API_URL must use the same Worker origin");
const configuredOrigin = configuredApp ?? configuredApi;
if (!configuredOrigin && config.api["workers_dev"] === false)
  throw new Error(
    "Automatic API origin requires workers_dev; configure a custom API_URL or enable workers_dev.",
  );
if (
  db.database_id &&
  !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(db.database_id)
)
  throw new Error("Invalid configured D1 ID");
if (kv.id && !/^[a-f0-9]{32}$/i.test(kv.id))
  throw new Error("Invalid configured KV ID");
const branch = process.env["WORKERS_CI_BRANCH"];
if (!dryRun && branch && branch !== "main")
  throw new Error(
    "Deployment targets production only; use --dry-run for preview builds.",
  );
const ciName = process.env["WRANGLER_CI_OVERRIDE_NAME"];
if (ciName && ciName !== config.api.name)
  throw new Error(
    "Cloudflare connected Worker name must match apps/api/wrangler.jsonc name",
  );
const account =
  process.env["CLOUDFLARE_ACCOUNT_ID"] ??
  (typeof config.api["account_id"] === "string"
    ? config.api["account_id"]
    : "");
// Validate credentials before local staging, but never read cloud state during --dry-run.
const cloud = dryRun
  ? undefined
  : new CloudResources(account, process.env["CLOUDFLARE_API_TOKEN"] ?? "");
const staged = await mkdtemp(resolve(tmpdir(), "xboard-cloud-release-"));
let phase = "local validation";
try {
  for (const target of ["worker", "assets"] as const) {
    const before = await artifactDigests(target);
    const dest = resolve(staged, target);
    await cp(resolve(root, outputDirectories[target]), dest, {
      recursive: true,
    });
    assertUnchanged(
      before,
      await artifactDigests(target, dest),
      `${target} frozen snapshot`,
    );
    assertUnchanged(
      before,
      await artifactDigests(target),
      `${target} source artifact`,
    );
  }
  const migrations = resolve(root, "packages/database/migrations");
  await cp(migrations, resolve(staged, "migrations"), { recursive: true });
  assertUnchanged(
    await directoryDigests(migrations),
    await directoryDigests(resolve(staged, "migrations")),
    "Frozen migrations",
  );
  const workerConfig = {
    ...config.api,
    $schema: undefined,
    main: "worker/index.js",
    no_bundle: true,
    find_additional_modules: true,
    rules: [{ type: "CompiledWasm", globs: ["**/*.wasm"], fallthrough: false }],
    vars: { ...vars },
    assets: { ...config.api.assets, directory: "assets" },
    d1_databases: [{ ...db, migrations_dir: "migrations" }],
    kv_namespaces: [{ ...kv }],
  };
  const configPath = resolve(staged, "wrangler.json");
  const saveConfig = () =>
    writeFile(configPath, JSON.stringify(workerConfig), { mode: 0o600 });
  await saveConfig();
  // Validate all local modules before provisioning, even on the first deployment.
  await run([
    "bun",
    "x",
    "wrangler",
    "deploy",
    "--dry-run",
    "--no-bundle",
    "--config",
    configPath,
  ]);
  await verifyRelease(["worker", "assets"]);
  if (dryRun) {
    console.log(
      `Cloud deployment dry run passed: D1 ${db.database_name}, KV ${config.api.name}-CACHE, Worker ${config.api.name} with unified static assets. No cloud requests or writes.`,
    );
  } else {
    phase = "resource discovery";
    // Resolve worker hostname before creating anything; an unconfigured account fails early.
    const origin =
      configuredOrigin ?? (await cloud!.workerOrigin(config.api.name));
    phase = "resource provisioning";
    const databaseId = await cloud!.database(db.database_name, db.database_id);
    const namespaceId = await cloud!.namespace(
      `${config.api.name}-CACHE`,
      kv.id,
    );
    workerConfig.d1_databases[0]!.database_id = databaseId;
    workerConfig.kv_namespaces[0]!.id = namespaceId;
    Object.assign(workerConfig, {
      account_id: account,
      ...(configuredOrigin ? {} : { workers_dev: true }),
    });
    workerConfig.vars = {
      ...vars,
      ENVIRONMENT: "production",
      APP_URL: origin,
      API_URL: origin,
      ALLOWED_ORIGINS: [...new Set([origin, ...customOrigins])].join(","),
    };
    await saveConfig();
    await mkdir(resolve(root, "build"), { recursive: true });
    const state = {
      version: 1,
      account_id: account,
      database_name: db.database_name,
      database_id: databaseId,
      namespace_id: namespaceId,
      worker: { name: config.api.name, url: origin },
      api: origin,
      user: origin,
      admin: origin + "/admin/",
      app_url: origin,
      release_sha256: createHash("sha256")
        .update(await readFile(resolve(root, "build/release.json")))
        .digest("hex"),
    };
    await writeJson(resolve(root, "build/deployment.json"), {
      ...state,
      status: "prepared",
      phase,
    });
    phase = "resolved configuration validation";
    await run([
      "bun",
      "x",
      "wrangler",
      "deploy",
      "--dry-run",
      "--no-bundle",
      "--config",
      configPath,
    ]);
    await verifyRelease(["worker", "assets"]);
    phase = "database migrations";
    await run([
      "bun",
      "x",
      "wrangler",
      "d1",
      "migrations",
      "apply",
      "DB",
      "--remote",
      "--config",
      configPath,
    ]);
    phase = "Worker deployment";
    await run([
      "bun",
      "x",
      "wrangler",
      "deploy",
      "--no-bundle",
      "--config",
      configPath,
    ]);
    await writeJson(resolve(root, "build/deployment.json"), {
      ...state,
      status: "deployed",
      deployed_at: new Date().toISOString(),
    });
    console.log(
      `Deployment complete. User: ${origin} Admin: ${origin}/admin/ API: ${origin}`,
    );
    console.log(
      "First administrator: add runtime Secrets ADMIN_EMAIL and ADMIN_PASSWORD to the API Worker, then sign in once at the admin URL. Existing administrators are never overwritten.",
    );
  }
} catch (error) {
  throw new Error(
    `Deployment stopped during ${phase}. Completed resources/migrations are retained; rerun after fixing the error. ${error instanceof Error ? error.message : "Unknown failure"}`,
  );
} finally {
  await rm(staged, { recursive: true, force: true });
}
