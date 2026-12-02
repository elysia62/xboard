import { Database } from "bun:sqlite";
import { readFile, readdir } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { schemaPath } from "./common";

export async function checkSchema(): Promise<void> {
  const files = (await readdir(dirname(schemaPath))).filter((name) =>
    name.endsWith(".sql"),
  );
  if (files.length !== 1 || files[0] !== basename(schemaPath))
    throw new Error(
      `Expected a single D1 migration named ${basename(schemaPath)}`,
    );

  const db = new Database(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(await readFile(schemaPath, "utf8"));
    if (
      db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()
        ?.integrity_check !== "ok" ||
      db.query("PRAGMA foreign_key_check").get()
    )
      throw new Error(
        "D1 schema failed SQLite integrity or foreign-key checks",
      );

    // Exercise the seeded settings, their view and the revision trigger in the new database.
    const policy = db.query<{ revision: number }, []>(
      "SELECT revision FROM registration_policy_live",
    );
    const initial = policy.get()?.revision;
    db.run("UPDATE v2_settings SET value=value WHERE key='registration_open'");
    if (initial !== 1 || policy.get()?.revision !== initial + 1)
      throw new Error("D1 schema did not advance the seeded settings revision");
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  if (Bun.argv.length > 2) throw new Error("Usage: bun run check:schema");
  await checkSchema();
  console.log(`Validated ${basename(schemaPath)} in a fresh SQLite database.`);
}
