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
import { root, run, writeJson } from "./common";

// Use the repository's pinned Wrangler and its native authentication/account
// selection. Captured discovery output is parsed, never printed on failure.
async function captureWrangler(args: string[]) {
  const child = Bun.spawn(
    [resolve(root, "node_modules/.bin/wrangler"), ...args],
    { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [exit, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exit, stdout };
}
async function databaseByName(name: string, configPath: string) {
  const result = await captureWrangler([
    "d1",
    "list",
    "--json",
    "--config",
    configPath,
  ]);
  if (result.exit !== 0)
    throw new Error(
      `Wrangler D1 discovery failed (exit ${result.exit}). Check the connected build's Cloudflare authentication and D1 permissions.`,
    );
  let rows: unknown;
  try {
    rows = JSON.parse(result.stdout);
  } catch {
    throw new Error(
      "Wrangler D1 discovery returned invalid JSON; deployment stopped.",
    );
  }
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (row) =>
        row !== null &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        typeof row.name === "string" &&
        row.name.length > 0 &&
        typeof row.uuid === "string" &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(row.uuid),
    )
  )
    throw new Error(
      "Wrangler D1 discovery returned an invalid database list; deployment stopped.",
    );
  const matches = rows.filter((row) => row.name === name);
  if (matches.length > 1)
    throw new Error(
      "Ambiguous D1 database name; deployment stopped without choosing a database.",
    );
  return matches[0] as { uuid: string; name: string } | undefined;
}
async function ensureDatabase(
  name: string,
  id: string | undefined,
  configPath: string,
) {
  const existing = await databaseByName(name, configPath);
  if (id) {
    if (!existing || existing.uuid !== id)
      throw new Error(
        "Configured D1 name and ID do not match the database selected by Wrangler.",
      );
    return id;
  }
  if (existing) return existing.uuid;
  const created = await captureWrangler([
    "d1",
    "create",
    name,
    "--update-config=false",
    "--config",
    configPath,
  ]);
  // A concurrent create or lost CLI response is successful only if a fresh,
  // valid list confirms exactly one matching database. Never parse error text.
  const confirmed = await databaseByName(name, configPath);
  if (!confirmed)
    throw new Error(
      `D1 creation could not be confirmed (Wrangler exit ${created.exit}). Check D1 permissions and retry; no migrations or Worker upload were attempted.`,
    );
  return confirmed.uuid;
}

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
const hasOrigin = (value: unknown): boolean =>
  value !== undefined && value !== "";
for (const key of ["APP_URL", "API_URL"])
  if (hasOrigin(vars[key]) && !productionOrigin(vars[key]))
    throw new Error(`Invalid configured ${key}: use an exact HTTPS origin`);
const suppliedOrigins =
  typeof vars["ALLOWED_ORIGINS"] === "string"
    ? vars["ALLOWED_ORIGINS"]
      ? vars["ALLOWED_ORIGINS"].split(",")
      : []
    : [];
if (
  vars["ALLOWED_ORIGINS"] !== undefined &&
  typeof vars["ALLOWED_ORIGINS"] !== "string"
)
  throw new Error("Invalid configured ALLOWED_ORIGINS");
const customOrigins = suppliedOrigins;
if (customOrigins.some((v) => !productionOrigin(v)))
  throw new Error("Invalid configured ALLOWED_ORIGINS");
const configuredApp = productionOrigin(vars["APP_URL"])
  ? vars["APP_URL"]
  : undefined;
const configuredApi = productionOrigin(vars["API_URL"])
  ? vars["API_URL"]
  : undefined;
if (configuredApp && configuredApi && configuredApp !== configuredApi)
  throw new Error("APP_URL and API_URL must use the same Worker origin");
const configuredOrigin = configuredApp ?? configuredApi;
if (
  db.database_id &&
  !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(db.database_id)
)
  throw new Error("Invalid configured D1 ID");
if (kv.id && !/^[a-f0-9]{32}$/i.test(kv.id))
  throw new Error("Invalid configured KV ID");
const branch = process.env["WORKERS_CI_BRANCH"];
if (!dryRun && branch && branch !== "main")
  throw new Error("Production deployment supports only the main branch.");
const ciName = process.env["WRANGLER_CI_OVERRIDE_NAME"];
if (ciName && ciName !== config.api.name)
  throw new Error(
    "Cloudflare connected Worker name must match apps/api/wrangler.jsonc name",
  );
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
    vars: {
      ...vars,
      ENVIRONMENT: "production",
      APP_URL: configuredOrigin ?? "",
      API_URL: configuredOrigin ?? "",
      ALLOWED_ORIGINS: [
        ...new Set([
          ...(configuredOrigin ? [configuredOrigin] : []),
          ...customOrigins,
        ]),
      ].join(","),
    },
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
      `Cloud deployment dry run passed: D1 ${db.database_name}, KV CACHE, Worker ${config.api.name} with unified static assets. No cloud requests or writes.`,
    );
  } else {
    phase = "D1 discovery and creation";
    const databaseId = await ensureDatabase(
      db.database_name,
      db.database_id,
      configPath,
    );
    workerConfig.d1_databases[0]!.database_id = databaseId;
    await saveConfig();
    await mkdir(resolve(root, "build"), { recursive: true });
    const state = {
      version: 1,
      database_name: db.database_name,
      database_id: databaseId,
      worker: { name: config.api.name },
      ...(configuredOrigin ? { origin: configuredOrigin } : {}),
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
      "Deployment complete. Open the Worker URL printed by Wrangler above; the administrator page is /admin/.",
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
