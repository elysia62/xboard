import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import type { MiniflareOptions } from "miniflare";
import type {
  AdminNode,
  AdminUserDetail,
  UserServiceUpdate,
} from "@xboard/api-client";
import type { SiteSettings } from "@xboard/contracts";
import type { ApiEnvelope, SqlRow, SqlValue } from "./test-types.ts";
import { installSchema } from "./sql.ts";
import { createAssets } from "./worker-server.ts";
export const U = "/api/v1/user",
  A = "/api/v2/admin";
export const now = () => Math.floor(Date.now() / 1000);
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
// getNodes includes telemetry and other read-only fields. Send the same editable
// fields and revision as the admin form.
export function nodeEditInput(node: AdminNode) {
  const {
    id,
    revision,
    code,
    name,
    type,
    host,
    port,
    server_port,
    group_ids,
    tags,
    protocol_settings,
    rate_bps,
    transfer_enable,
    sort,
    machine_id,
    parent_id,
    route_ids,
    rate_time_ranges,
    show,
    enabled,
    rate_time_enable,
  } = node;
  return {
    id,
    revision,
    code,
    name,
    type,
    host,
    port,
    server_port,
    group_ids,
    tags,
    protocol_settings,
    rate_bps,
    transfer_enable,
    sort,
    machine_id,
    parent_id,
    route_ids,
    rate_time_ranges,
    show: !!show,
    enabled: !!enabled,
    rate_time_enable: !!rate_time_enable,
  };
}
export async function harness(
  count = 6,
  bindings: Record<string, unknown> = {},
  {
    assets = false,
    outboundService,
    site = {
      subscribe_path: "s",
    },
  }: {
    assets?: boolean;
    outboundService?: MiniflareOptions["outboundService"];
    site?: Partial<SiteSettings> | null;
  } = {},
) {
  const build = fileURLToPath(new URL("../build/worker/", import.meta.url));
  const files = (await readdir(build)).filter((n) =>
    /\.(js|mjs|wasm)$/.test(n),
  );
  const entry = files.find((n) => /^index\.(?:m?js)$/.test(n));
  assert.ok(entry, "Run bun run check:bundle first");
  const tokens = Array.from({ length: count }, () =>
    randomBytes(32).toString("hex"),
  );
  const nodeToken = randomBytes(32).toString("hex");
  const mf = new Miniflare({
    modulesRoot: build,
    modules: [entry, ...files.filter((n) => n !== entry)].map((n) => ({
      type: n.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
      path: join(build, n),
    })),
    compatibilityDate: "2026-11-17",
    ...(assets ? { serviceBindings: { ASSETS: await createAssets() } } : {}),
    d1Databases: ["DB"],
    kvNamespaces: ["CACHE"],
    bindings: Object.fromEntries(
      Object.entries({
        ENVIRONMENT: "development",
        NODE_TOKEN: nodeToken,
        ...bindings,
      }).filter(([, value]) => value !== undefined),
    ),
    outboundService:
      outboundService ??
      (() => {
        throw new Error(
          "External requests are prohibited in integration tests",
        );
      }),
  });
  const db = await mf.getD1Database("DB");
  const run = (sql: string, ...values: SqlValue[]) =>
    db
      .prepare(sql)
      .bind(...values)
      .run();
  const one = <T = SqlRow>(sql: string, ...values: SqlValue[]) =>
    db
      .prepare(sql)
      .bind(...values)
      .first<T>();
  await installSchema(db);
  if (site)
    await run(
      "UPDATE v2_settings SET value=? WHERE key='site'",
      JSON.stringify(site),
    );
  await run(
    "INSERT INTO v2_server_group(id,name) VALUES(1,'Assigned'),(2,'Custom')",
  );
  await run(
    "INSERT INTO v2_plan(id,name,group_id,transfer_enable,renew,reset_policy) VALUES(1,'Assigned',1,1000000,1,'monthly'),(2,'Limited',1,1000000,1,'yearly')",
  );
  for (let id = 1; id <= count; id++) {
    await run(
      "INSERT INTO v2_user(id,email,password,uuid,token,is_admin) VALUES(?,?,?,?,?,?)",
      id,
      `user${id}@example.test`,
      "unused-fixture-hash",
      randomUUID(),
      randomBytes(32).toString("hex"),
      +(id === 1),
    );
    await run(
      "INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,unixepoch(),unixepoch()+3600)",
      digest(tokens[id - 1]!),
      id,
    );
  }
  const request = (
    path: string,
    uid = 2,
    data?: unknown,
    headers: Record<string, string> = {},
  ) =>
    mf.dispatchFetch("https://api.test" + path, {
      method: data === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(uid ? { authorization: "Bearer " + tokens[uid - 1] } : {}),
        ...headers,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
  const api = async <T = unknown>(
    path: string,
    uid = 2,
    data?: unknown,
    expected = 200,
  ): Promise<T> => {
    const response = await request(path, uid, data),
      value = (await response.json()) as ApiEnvelope<T>;
    assert.equal(
      response.status,
      expected,
      path + ": " + JSON.stringify(value),
    );
    if (!response.ok) {
      assert.ok(value.error);
      assert.equal(
        value.error.request_id,
        response.headers.get("x-request-id"),
      );
    }
    return value.data;
  };
  const grant = async (
    uid: number,
    fields: Partial<UserServiceUpdate> = {},
  ) => {
    const user = await api<AdminUserDetail>(A + "/user/detail?id=" + uid, 1);
    const input = {
      id: uid,
      config_version: user.config_version,
      request_id: randomUUID(),
      note: "Administrator assigned entitlement",
      plan_id: 1,
      group_id: 1,
      transfer_enable: 2000000,
      expired_at: now() + 5 * 86400,
      speed_limit: 50,
      device_limit: 3,
      reset_traffic_method: "monthly",
      reset_usage: true,
      ...fields,
    };
    await api(A + "/user/update", 1, input);
    return input;
  };
  return {
    mf,
    db,
    run,
    one,
    request,
    api,
    grant,
    tokens,
    nodeToken,
    dispose: () => mf.dispose(),
  };
}
