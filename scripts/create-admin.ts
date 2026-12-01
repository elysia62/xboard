import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  apiConfig,
  databaseScope,
  exists,
  quoteSql,
  root,
  run,
} from "./common";
import { configurations } from "./preflight";

const { scope, flags } = databaseScope(Bun.argv.slice(2));
await configurations(scope === "--remote");
const email = process.env["XBOARD_ADMIN_EMAIL"]?.trim().toLowerCase();
const password = process.env["XBOARD_ADMIN_PASSWORD"];
if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
  throw new Error("Set a valid XBOARD_ADMIN_EMAIL");
if (
  !password ||
  password.length < 12 ||
  new TextEncoder().encode(password).length > 128
)
  throw new Error(
    "Set XBOARD_ADMIN_PASSWORD: at least 12 characters and at most 128 UTF-8 bytes",
  );
const wasmDirectory = resolve(root, "packages/wasm/generated/worker");
if (
  !(await exists(resolve(wasmDirectory, "xboard_wasm.js"))) ||
  !(await exists(resolve(wasmDirectory, "xboard_wasm_bg.wasm")))
)
  throw new Error("Compile password hashing first: bun run build:wasm");
const { initSync, hash_password } =
  await import("../packages/wasm/generated/worker/xboard_wasm.js");
initSync({
  module: await readFile(resolve(wasmDirectory, "xboard_wasm_bg.wasm")),
});
const hash = hash_password(
  password,
  crypto.getRandomValues(new Uint8Array(16)),
);
const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
  "hex",
);
const directory = await mkdtemp(join(tmpdir(), "xboard-admin-"));
const sql = join(directory, "create-admin.sql");
try {
  // INSERT refuses an existing email; an existing user is never silently promoted.
  await writeFile(
    sql,
    `INSERT INTO v2_user(email,password,uuid,token,is_admin) VALUES(${quoteSql(email)},${quoteSql(hash)},${quoteSql(crypto.randomUUID())},${quoteSql(token)},1);\n`,
    { mode: 0o600 },
  );
  const env = { ...process.env };
  delete env["XBOARD_ADMIN_EMAIL"];
  delete env["XBOARD_ADMIN_PASSWORD"];
  await run(
    [
      "bun",
      "x",
      "wrangler",
      "d1",
      "execute",
      "DB",
      ...flags,
      "--config",
      apiConfig,
      "--file",
      sql,
    ],
    root,
    env,
  );
  console.log(
    "Administrator created. Credentials were not written to project files.",
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
