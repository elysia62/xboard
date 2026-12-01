import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { statements } from "./sql.mjs";

/** Test-only wrapper around the real release bundle. Product SQL and migrations
 * execute unchanged; D1 metadata excludes optional read-only EXPLAIN diagnostics. */
export async function d1AuditHarness() {
  const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
  const files = (await readdir(build)).filter((name) =>
    /\.(js|mjs|wasm)$/.test(name),
  );
  const entry = files.find((name) => /^index\.(m?js)$/.test(name));
  assert.ok(entry, "Build the Worker before running the D1 budget regression");
  const wrapper = `import app from './${entry}';
export default { async fetch(request, env, ctx) {
  const records = [], originals = new WeakMap();
  const explain = request.headers.get('x-test-explain') === '1';
  async function record(item, result) {
    const row = { sql: item.sql, read: result.meta?.rows_read ?? 0,
      written: result.meta?.rows_written ?? 0, changes: result.meta?.changes ?? 0 };
    if (explain) row.plan = (await env.DB.prepare('EXPLAIN QUERY PLAN ' + item.sql).bind(...item.values).all()).results;
    records.push(row);
    return result;
  }
  function wrap(stmt, sql, values = []) {
    const item = { stmt, sql, values };
    const proxy = {
      bind(...values) { return wrap(stmt.bind(...values), sql, values); },
      async all() { return record(item, await stmt.all()); },
      async run() { return record(item, await stmt.run()); },
      async first(column) { const result = await record(item, await stmt.all());
        const first = result.results[0] ?? null; return column && first ? first[column] : first; },
      raw(options) { return stmt.raw(options); },
    };
    originals.set(proxy, item);
    return proxy;
  }
  const DB = {
    prepare(sql) { return wrap(env.DB.prepare(sql), sql); },
    async batch(input) {
      const items = input.map((stmt) => originals.get(stmt));
      const result = await env.DB.batch(items.map((item) => item.stmt));
      for (let i = 0; i < result.length; i++) await record(items[i], result[i]);
      return result;
    },
    exec(...args) { return env.DB.exec(...args); },
  };
  const response = await app.fetch(request, { ...env, DB }, ctx);
  const result = new Response(response.body, response);
  result.headers.set('x-test-d1', JSON.stringify(records));
  return result;
} };`;
  const token = randomBytes(32).toString("hex");
  const mf = new Miniflare({
    modulesRoot: build,
    modules: [
      {
        type: "ESModule",
        path: join(build, "d1-audit.mjs"),
        contents: wrapper,
      },
      ...files.map((name) => ({
        type: name.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
        path: join(build, name),
      })),
    ],
    compatibilityDate: "2026-11-17",
    d1Databases: ["DB"],
    kvNamespaces: ["CACHE"],
    bindings: {
      ENVIRONMENT: "development",
      APP_URL: "https://panel.test",
      API_URL: "https://api.test",
      ALLOWED_ORIGINS: "https://panel.test",
      NODE_TOKEN: token,
    },
    outboundService: () => {
      throw new Error("D1 budget tests prohibit external requests");
    },
  });
  try {
    const db = await mf.getD1Database("DB");
    const directory = new URL(
      "../packages/database/migrations/",
      import.meta.url,
    );
    for (const name of (await readdir(directory))
      .filter((name) => name.endsWith(".sql"))
      .sort())
      await db.batch(
        statements(await readFile(new URL(name, directory), "utf8")).map(
          (sql) => db.prepare(sql),
        ),
      );
    const run = (sql, ...values) =>
      db
        .prepare(sql)
        .bind(...values)
        .run();
    const all = async (sql, ...values) =>
      (
        await db
          .prepare(sql)
          .bind(...values)
          .all()
      ).results;
    const one = (sql, ...values) =>
      db
        .prepare(sql)
        .bind(...values)
        .first();
    async function request(
      path,
      {
        node = 1,
        data,
        id,
        expected = 200,
        explain = false,
        headers = {},
      } = {},
    ) {
      const response = await mf.dispatchFetch(
        `https://api.test${path}?node_id=${node}&token=${token}`,
        {
          method: data === undefined ? "GET" : "POST",
          headers: {
            "content-type": "application/json",
            ...(id ? { "x-report-id": id } : {}),
            ...(explain ? { "x-test-explain": "1" } : {}),
            ...headers,
          },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        },
      );
      const body = await response.text();
      assert.equal(response.status, expected, path + ": " + body);
      const statements = JSON.parse(response.headers.get("x-test-d1"));
      return {
        body: body ? JSON.parse(body) : null,
        headers: response.headers,
        statements,
        read: statements.reduce((sum, statement) => sum + statement.read, 0),
        written: statements.reduce(
          (sum, statement) => sum + statement.written,
          0,
        ),
      };
    }
    return {
      mf,
      db,
      token,
      run,
      all,
      one,
      request,
      dispose: () => mf.dispose(),
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}
