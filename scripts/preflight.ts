import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { apiConfig, exists, isPlaceholder, root } from "./common";
import { verifyRelease } from "./artifacts";
import { subscriptionPath } from "../packages/contracts/src/subscription-path";

export interface ApiConfiguration {
  name: string;
  main: string;
  compatibility_date: string;
  vars: Record<string, unknown>;
  assets: AssetConfiguration;
  d1_databases: {
    binding: string;
    database_name: string;
    database_id?: string;
    migrations_dir: string;
  }[];
  kv_namespaces: { binding: string; id?: string }[];
  [key: string]: unknown;
}
export interface AssetConfiguration {
  directory: string;
  binding: "ASSETS";
  html_handling: "none";
  not_found_handling: "none";
  run_worker_first: string[];
}
function validateAssets(
  value: unknown,
  directory: string,
  prefix: string,
): asserts value is AssetConfiguration {
  const requiredWorkerRoutes = [
    "/api",
    "/api/*",
    "/admin",
    `/${prefix}`,
    `/${prefix}/*`,
  ];
  if (
    !object(value) ||
    value["directory"] !== directory ||
    value["binding"] !== "ASSETS" ||
    value["html_handling"] !== "none" ||
    value["not_found_handling"] !== "none" ||
    !Array.isArray(value["run_worker_first"]) ||
    value["run_worker_first"].length !== requiredWorkerRoutes.length ||
    !requiredWorkerRoutes.every((path) =>
      (value["run_worker_first"] as unknown[]).includes(path),
    ) ||
    Object.keys(value).some(
      (key) =>
        ![
          "directory",
          "binding",
          "html_handling",
          "not_found_handling",
          "run_worker_first",
        ].includes(key),
    )
  )
    throw new Error(
      "Worker assets must use the unified static directory, ASSETS binding, explicit none HTML/fallback handling, and API/admin/subscription worker-first routes matching SUBSCRIBE_PATH",
    );
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function name(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
}
function date(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}
export function productionOrigin(value: unknown): value is string {
  if (typeof value !== "string" || isPlaceholder(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      value === url.origin &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.hostname.includes(".") &&
      !url.hostname.endsWith(".localhost") &&
      !url.hostname.endsWith(".local") &&
      !url.hostname.endsWith(".test") &&
      !/^[\d.]+$/.test(url.hostname) &&
      !url.hostname.startsWith("[")
    );
  } catch {
    return false;
  }
}

export async function publicBuildInputs(): Promise<void> {
  // Vite automatically loads these files. Their values are not inspected or copied;
  // both frontends use same-origin API requests in the single Worker.
  for (const target of ["user", "admin"])
    for (const name of [
      ".env",
      ".env.local",
      ".env.production",
      ".env.production.local",
    ]) {
      if (await exists(resolve(root, `apps/${target}-web`, name)))
        throw new Error(
          "Production frontend builds do not accept frontend dotenv files; use the checked-in Vite config and runtime API configuration",
        );
    }
  if (Object.keys(process.env).some((key) => key.startsWith("VITE_")))
    throw new Error(
      "Production frontend builds do not accept untracked VITE_* environment overrides",
    );
}

export async function configurations(production = false): Promise<{
  api: ApiConfiguration;
}> {
  const api: unknown = Bun.JSONC.parse(await readFile(apiConfig, "utf8"));
  if (
    !object(api) ||
    !name(api["name"]) ||
    typeof api["main"] !== "string" ||
    !date(api["compatibility_date"]) ||
    !object(api["vars"]) ||
    !Array.isArray(api["d1_databases"]) ||
    !Array.isArray(api["kv_namespaces"])
  ) {
    throw new Error(
      "Invalid API Wrangler configuration: check name, main, compatibility_date, vars and bindings",
    );
  }
  // The root file lets Cloudflare Git Builds discover this monorepo's Worker.
  const prefix = subscriptionPath(api["vars"]["SUBSCRIBE_PATH"]);
  const discoveryPath = resolve(root, "wrangler.jsonc");
  if (await exists(discoveryPath)) {
    const discovery: unknown = Bun.JSONC.parse(
      await readFile(discoveryPath, "utf8"),
    );
    if (
      !object(discovery) ||
      discovery["name"] !== api["name"] ||
      discovery["main"] !== "build/worker/index.js"
    )
      throw new Error(
        "Root wrangler.jsonc discovery name must match the Worker; main must be build/worker/index.js",
      );
    validateAssets(discovery["assets"], "apps/web/dist", prefix);
  }
  validateAssets(api["assets"], "../web/dist", prefix);
  if (
    api["build"] ||
    api["env"] ||
    api["site"] ||
    api["services"] ||
    api["pages_build_output_dir"]
  )
    throw new Error(
      "Release tooling requires one explicit Worker configuration without build/env/site/service overrides",
    );
  const db = api["d1_databases"].filter(
    (value: unknown) => object(value) && value["binding"] === "DB",
  ) as Record<string, unknown>[];
  const kv = api["kv_namespaces"].filter(
    (value: unknown) => object(value) && value["binding"] === "CACHE",
  ) as Record<string, unknown>[];
  if (
    db.length !== 1 ||
    typeof db[0]?.["database_name"] !== "string" ||
    typeof db[0]["migrations_dir"] !== "string" ||
    kv.length !== 1
  )
    throw new Error("Configure exactly one D1 DB and one KV CACHE binding");
  if (
    resolve(root, "apps/api", db[0]["migrations_dir"]) !==
    resolve(root, "packages/database/migrations")
  )
    throw new Error(
      "DB migrations_dir must point to packages/database/migrations",
    );
  if (!(await exists(resolve(root, "apps/api", api["main"]))))
    throw new Error("API entry point is missing");
  if (
    Object.keys(api["vars"]).some((key) =>
      /(?:SECRET|PASSWORD|PRIVATE_KEY|API_KEY|NODE_TOKEN)$/.test(key),
    )
  )
    throw new Error("Store credentials as Wrangler Secrets, not vars");
  if (production) {
    await publicBuildInputs();
    const vars = api["vars"];
    if (
      vars["ENVIRONMENT"] !== "production" ||
      (vars["APP_URL"] !== "" && !productionOrigin(vars["APP_URL"])) ||
      (vars["API_URL"] !== "" && !productionOrigin(vars["API_URL"])) ||
      typeof vars["ALLOWED_ORIGINS"] !== "string"
    )
      throw new Error(
        "Configure real HTTPS production origins (without paths, ports, credentials or placeholders), or leave them empty for same-origin hosting",
      );
    if (
      vars["APP_URL"] &&
      vars["API_URL"] &&
      vars["APP_URL"] !== vars["API_URL"]
    )
      throw new Error("APP_URL and API_URL must use the same Worker origin");
    const origins =
      vars["ALLOWED_ORIGINS"] === "" ? [] : vars["ALLOWED_ORIGINS"].split(",");
    const origin = vars["APP_URL"] || vars["API_URL"];
    if (
      origins.some((origin) => !productionOrigin(origin)) ||
      (origins.length > 0 &&
        typeof origin === "string" &&
        origin !== "" &&
        !origins.includes(origin)) ||
      new Set(origins).size !== origins.length
    )
      throw new Error(
        "ALLOWED_ORIGINS must list distinct, exact HTTPS origins including the shared Worker APP_URL",
      );
    if (
      db[0]["database_id"] !== undefined &&
      (typeof db[0]["database_id"] !== "string" ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(
          db[0]["database_id"],
        ) ||
        isPlaceholder(db[0]["database_id"]))
    )
      throw new Error("Configure a real D1 database_id UUID");
    if (
      kv[0]?.["id"] !== undefined &&
      (typeof kv[0]?.["id"] !== "string" ||
        !/^[0-9a-f]{32}$/i.test(kv[0]["id"]) ||
        /^0+$/.test(kv[0]["id"]))
    )
      throw new Error("Configure a real 32-hex KV namespace id");
  }
  return { api: api as unknown as ApiConfiguration };
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const production = args.includes("--production");
  const checkArtifacts = args.includes("--artifacts") || production;
  if (
    args.some((arg) => !["--production", "--artifacts"].includes(arg)) ||
    new Set(args).size !== args.length
  )
    throw new Error("Usage: bun run preflight [--production] [--artifacts]");
  await configurations(production);
  if (checkArtifacts) await verifyRelease(["worker", "assets"]);
  console.log(
    `Preflight passed: ${production ? "production" : "local/sample"} configuration${checkArtifacts ? " and matching build artifacts" : ""}. No cloud calls were made; runtime Secrets and account access are not checked.`,
  );
}
