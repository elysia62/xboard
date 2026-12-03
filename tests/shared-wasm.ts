import { required } from "./test-types.ts";
import type { ProtocolFixture } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const sqliteModule = "node:sqlite";
const { DatabaseSync } = (await import(sqliteModule)) as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...values: (string | number | null)[]): unknown;
    };
    close(): void;
  };
};
type WasmHost = typeof import("../packages/wasm/generated/xboard_wasm.js");
const hostUrl = new URL(
  "../packages/wasm/generated/xboard_wasm.js",
  import.meta.url,
);
const syncHost = (await import(hostUrl.href + "?sync")) as WasmHost;
const asyncHost = (await import(hostUrl.href + "?async")) as WasmHost;

const root = fileURLToPath(new URL("../", import.meta.url));
const files = async (directory: string): Promise<string[]> =>
  (
    await Promise.all(
      (await readdir(directory, { withFileTypes: true })).map((entry) =>
        entry.isDirectory()
          ? files(join(directory, entry.name))
          : join(directory, entry.name),
      ),
    )
  ).flat();
const generated = await files(resolve(root, "packages/wasm/generated"));
const wasmFiles = generated.filter((file) => file.endsWith(".wasm"));
assert.equal(wasmFiles.length, 1, "Only one Rust artifact is generated");
assert.ok(
  generated.every((file) => !/generated\/(browser|worker)\//.test(file)),
);
const bytes = await readFile(required(wasmFiles[0]));
const digest = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
const hash = digest(bytes);
for (const directory of ["build/worker", "apps/web/dist"]) {
  const copies = (await files(resolve(root, directory))).filter((file) =>
    file.endsWith(".wasm"),
  );
  assert.equal(copies.length, 1, `${directory} must package only one WASM`);
  assert.equal(
    digest(await readFile(required(copies[0]))),
    hash,
    `${directory} must use the shared bytes`,
  );
}
const dist = resolve(root, "apps/web/dist");
const staticWasm = (await files(dist)).find((file) => file.endsWith(".wasm"));
const staticUrl = "/" + relative(dist, required(staticWasm));
assert.match(staticUrl, /^\/admin\/assets\/[^/]+\.wasm$/);
for (const directory of ["assets", "admin/assets"]) {
  const scripts = await Promise.all(
    (await files(resolve(dist, directory)))
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFile(file, "utf8")),
  );
  assert.equal(
    scripts.some((source) => source.includes(staticUrl)),
    directory === "admin/assets",
  );
}

// Separate module instances exercise the Worker synchronous and browser async loaders.
syncHost.initSync({ module: new WebAssembly.Module(new Uint8Array(bytes)) });
await asyncHost.default({ module_or_path: bytes });
for (const name of [
  "generate_subscription",
  "prepare_traffic_report",
  "hash_password",
  "generate_ech_keypair",
] as const)
  assert.equal(
    typeof asyncHost[name],
    "function",
    `Shared module exports ${name}`,
  );
const protocols = [
  "vmess",
  "vless",
  "trojan",
  "shadowsocks",
  "hysteria2",
  "tuic",
  "anytls",
  "naive",
  "socks",
  "http",
];
const credential = "550e8400-e29b-41d4-a716-446655440000";
const node = (protocol: string): ProtocolFixture => ({
  id: 1,
  name: protocol,
  protocol,
  host: "edge.example.test",
  port: 443,
  tls: {
    enabled: [
      "vless",
      "trojan",
      "hysteria2",
      "tuic",
      "anytls",
      "naive",
    ].includes(protocol),
  },
});
const fixtures: ProtocolFixture[] = protocols.map(node);
fixtures.push({
  ...node("http"),
  tls: { enabled: true, server_name: "certificate.example.test" },
});
for (const length of [16, 32])
  fixtures.push({
    ...node("shadowsocks"),
    cipher: `2022-blake3-aes-${length * 8}-gcm`,
    ss2022: { server_key: Buffer.alloc(length, 7).toString("base64") },
  });
for (const fixture of fixtures) {
  for (const format of ["clash", "sing_box", "base64"]) {
    const request = JSON.stringify({
      format,
      credential,
      user_id: 73,
      nodes: [fixture],
    });
    const output = syncHost.generate_subscription(request);
    assert.equal(asyncHost.generate_subscription(request), output);
    assert.equal(
      JSON.parse(output).count,
      fixture.protocol === "naive" && format === "clash" ? 0 : 1,
      `${fixture.protocol} ${format}`,
    );
  }
}
const db = new DatabaseSync(":memory:");
try {
  db.exec(
    await readFile(
      resolve(root, "packages/database/migrations/0001_schema.sql"),
      "utf8",
    ),
  );
  const insert = db.prepare(
    "INSERT INTO v2_server(name,type,host,port,server_port,group_ids) VALUES(?,?,?,443,443,'[]')",
  );
  for (const protocol of protocols)
    insert.run(protocol, protocol, "edge.example.test");
  for (const protocol of ["mieru", "hysteria", "socks5"]) {
    assert.throws(
      () => insert.run(protocol, protocol, "edge.example.test"),
      /CHECK constraint/,
    );
    for (const host of [syncHost, asyncHost])
      assert.throws(
        () =>
          host.generate_subscription(
            JSON.stringify({
              format: "clash",
              credential,
              nodes: [node(protocol)],
            }),
          ),
        /unknown variant/,
      );
  }
} finally {
  db.close();
}
console.log(
  `Shared WASM: ${bytes.length} bytes, SHA-256 ${hash}; one artifact/static URL, identical host output for 10 protocols + HTTPS + SS2022, SQL/Rust reject removed types`,
);
