import { readJson } from "./protocol-fixtures.ts";
import type { ClashDocument, NodeConfiguration } from "./protocol-fixtures.ts";
import type { SubscriptionNode } from "../packages/contracts/src/index.ts";
import { required } from "./test-types.ts";
import type { AdminNode, UserCredential } from "./protocol-fixtures.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { A, U, harness, nodeEditInput } from "./harness.ts";

const h = await harness(4);
const base = A + "/server/manage";
const list = () => h.api<AdminNode[]>(base + "/getNodes?all=1", 1);
const get = async (id: number) =>
  required((await list()).find((node) => node.id === id));
const input = (name: string, extra: unknown, fields = {}) => ({
  name,
  type: "vless",
  host: "upload.example.test",
  port: 443,
  server_port: 8443,
  group_ids: [1],
  protocol_settings: {
    tls: { enabled: true, server_name: "upload.example.test" },
    transport: {
      kind: "xhttp",
      path: "/up",
      host: "front.example.test",
      mode: "packet-up",
      extra,
    },
  },
  ...fields,
});
const create = async (name: string, extra: unknown, fields = {}) => {
  await h.api(base + "/save", 1, input(name, extra, fields));
  return required((await list()).find((node) => node.name === name));
};
const update = (node: AdminNode, extra: unknown, status = 200) =>
  h.api(
    base + "/save",
    1,
    {
      ...nodeEditInput(node),
      request_id: randomUUID(),
      protocol_settings: {
        ...node.protocol_settings,
        transport: { ...node.protocol_settings.transport, extra },
      },
    },
    status,
  );
const download = {
  address: "download.example.test",
  port: 443,
  network: "xhttp",
  security: "tls",
  tlsSettings: {
    serverName: "download.example.test",
    allowInsecure: false,
    alpn: ["h2"],
    fingerprint: "chrome",
  },
  xhttpSettings: {
    path: "/down",
    host: "download-front.example.test",
    headers: { "X-Download": "download-route" },
    xPaddingBytes: "128-256",
    noGRPCHeader: true,
    xmux: {
      maxConcurrency: "8",
      hMaxRequestTimes: "100-200",
      hMaxReusableSecs: "100-300",
      hKeepAlivePeriod: 15,
    },
  },
};
const extra = {
  headers: { "X-Route": "upload-route", "User-Agent": "Xboard-Transport-Test" },
  xPaddingBytes: "128-256",
  noGRPCHeader: true,
  noSSEHeader: true,
  scMaxEachPostBytes: "65536-131072",
  scMinPostsIntervalMs: "10-20",
  scMaxBufferedPosts: 32,
  scStreamUpServerSecs: "20-40",
  xmux: {
    maxConcurrency: 0,
    maxConnections: 2,
    cMaxReuseTimes: 100,
    hMaxRequestTimes: "100-200",
    hMaxReusableSecs: "100-300",
    hKeepAlivePeriod: 15,
  },
  downloadSettings: download,
};
const normalized = {
  ...extra,
  xmux: {
    ...extra.xmux,
    maxConcurrency: "0",
    maxConnections: "2",
    cMaxReuseTimes: "100",
  },
};

try {
  await h.grant(2);
  await h.grant(3, { group_id: 2 });
  const token = required(
    await h.one<UserCredential>("SELECT token FROM v2_user WHERE id=2"),
  ).token;
  const sub = (flag: string, name: string, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${token}&flag=${flag}&filter=${encodeURIComponent(name)}`,
      { headers },
    );
  const config = (id: number, v2 = false, headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test${v2 ? "/api/v2/server/config" : "/api/v1/server/UniProxy/config"}?token=${h.nodeToken}&node_id=${id}`,
      { headers },
    );
  const uriExtra = async (node: AdminNode) => {
    const response = await sub("base64", node.name);
    assert.equal(response.status, 200);
    const uri = new URL(
      Buffer.from(await response.text(), "base64")
        .toString()
        .trim(),
    );
    assert.equal(uri.searchParams.get("type"), "xhttp");
    return JSON.parse(required(uri.searchParams.get("extra")));
  };

  await h.api(base + "/save", 2, input("Forbidden extra", extra), 403);
  let node = await create("Advanced XHTTP", extra);
  assert.deepEqual(node.protocol_settings.transport.extra, normalized);
  const v1 = await config(node.id),
    oldConfigETag = v1.headers.get("etag");
  const v1Json = await readJson<NodeConfiguration>(v1);
  assert.deepEqual(v1Json.networkSettings.extra, normalized);
  assert.deepEqual(
    await readJson<NodeConfiguration>(await config(node.id, true)),
    v1Json,
  );
  assert.deepEqual(await uriExtra(node), normalized);
  const oldResponse = await sub("clash", node.name),
    oldETag = oldResponse.headers.get("etag");
  assert.equal(oldResponse.status, 200);
  const oldClash = await readJson<ClashDocument>(oldResponse),
    opts = required(oldClash.proxies[0])["xhttp-opts"];
  assert.equal(required(opts)["x-padding-bytes"], "128-256");
  assert.equal(required(opts)["no-grpc-header"], true);
  assert.deepEqual(required(opts).headers, normalized.headers);
  assert.equal(
    required(required(opts)["reuse-settings"])["max-connections"],
    "2",
  );
  assert.equal(
    required(required(opts)["reuse-settings"])["h-keep-alive-period"],
    15,
  );
  const visible = await h.api<SubscriptionNode[]>(U + "/server/fetch", 2);
  assert.deepEqual(
    required(visible.find((item) => item.id === node.id)).transport.extra,
    normalized,
  );
  assert.equal(
    (await h.api<SubscriptionNode[]>(U + "/server/fetch", 3)).length,
    0,
  );
  for (const flag of [
    "sing_box",
    "surge",
    "quantumult_x",
    "stash",
    "loon",
    "surfboard",
    "shadowrocket",
  ])
    assert.equal(
      (await sub(flag, node.name)).status,
      422,
      flag + " must not downgrade XHTTP",
    );
  console.log(
    "✓ XHTTP extra normalizes and survives D1, V1/V2, entitlement filtering, public preview and supported subscriptions",
  );

  const alias = await create(
    "Advanced XHTTP alias",
    {},
    {
      parent_id: node.id,
      parent_revision: node.revision,
      host: "alias.example.test",
    },
  );
  assert.deepEqual(alias.protocol_settings.transport.extra, normalized);
  const copy = await h.api<{ id: number }>(base + "/copy", 1, {
    id: node.id,
    revision: node.revision,
    name: "Copied XHTTP",
    request_id: randomUUID(),
  });
  const copied = await get(copy.id);
  assert.equal(copied.enabled, 0);
  assert.deepEqual(copied.protocol_settings.transport.extra, normalized);
  const updated = {
    ...normalized,
    headers: { ...normalized.headers, "X-Route": "new-route" },
  };
  await update(node, updated);
  const stale = node;
  node = await get(node.id);
  assert.deepEqual(
    (await get(alias.id)).protocol_settings.transport.extra,
    updated,
  );
  await update(stale, normalized, 409);
  const changedConfig = await config(node.id, false, {
    "if-none-match": oldConfigETag,
  });
  assert.equal(changedConfig.status, 200);
  assert.notEqual(changedConfig.headers.get("etag"), oldConfigETag);
  await changedConfig.text();
  const changedSub = await sub("clash", node.name, {
    "if-none-match": oldETag,
  });
  assert.equal(changedSub.status, 200);
  assert.notEqual(changedSub.headers.get("etag"), oldETag);
  assert.equal(
    required(
      required(
        required((await readJson<ClashDocument>(changedSub)).proxies[0])[
          "xhttp-opts"
        ],
      ).headers,
    )["X-Route"],
    "new-route",
  );
  console.log(
    "✓ Parent propagation, disabled copy, stale-edit protection, node ETag and subscription cache refresh preserve advanced settings",
  );

  const differentPadding = await create("Independent download padding", {
    ...normalized,
    downloadSettings: {
      ...download,
      xhttpSettings: { ...download.xhttpSettings, xPaddingBytes: "300-400" },
    },
  });
  assert.equal((await sub("clash", differentPadding.name)).status, 422);
  assert.equal(
    (await uriExtra(differentPadding)).downloadSettings.xhttpSettings
      .xPaddingBytes,
    "300-400",
  );
  const differentHeader = await create("Independent download GRPC", {
    ...normalized,
    downloadSettings: {
      ...download,
      xhttpSettings: { ...download.xhttpSettings, noGRPCHeader: false },
    },
  });
  assert.equal((await sub("clash", differentHeader.name)).status, 422);
  assert.equal(
    (await uriExtra(differentHeader)).downloadSettings.xhttpSettings
      .noGRPCHeader,
    false,
  );
  const query = await create("Independent download query", {
    ...normalized,
    downloadSettings: {
      ...download,
      xhttpSettings: { ...download.xhttpSettings, path: "/down?route=two" },
    },
  });
  assert.equal((await sub("clash", query.name)).status, 422);
  assert.equal(
    (await uriExtra(query)).downloadSettings.xhttpSettings.path,
    "/down?route=two",
  );
  const sentinel = await create("Default XHTTP padding", {
    xPaddingBytes: 0,
    xmux: {},
  });
  const sentinelOpts = (
    await readJson<ClashDocument>(await sub("clash", sentinel.name))
  ).proxies[0]!["xhttp-opts"];
  assert.equal(
    required(sentinelOpts)["x-padding-bytes"],
    "100-1000",
    "Xray zero means default padding, never disable padding",
  );
  assert.equal(
    required(required(sentinelOpts)["reuse-settings"])["max-connections"],
    "3",
  );
  assert.equal(
    required(required(sentinelOpts)["reuse-settings"])["h-max-request-times"],
    "600-900",
  );
  console.log(
    "✓ Independent downlink semantics and Xray defaults are preserved; unsupported Mihomo combinations fail visibly",
  );

  const h1Download = await create("Explicit Go TLS download", {
    downloadSettings: {
      ...download,
      tlsSettings: {
        serverName: "download.example.test",
        alpn: ["http/1.1"],
        fingerprint: "unsafe",
      },
      xhttpSettings: { path: "/down" },
    },
  });
  const h1Opts = (
    await readJson<ClashDocument>(await sub("clash", h1Download.name))
  ).proxies[0]!["xhttp-opts"]!["download-settings"];
  assert.equal(required(h1Opts)["client-fingerprint"], "none");
  assert.equal(required(h1Opts)["skip-cert-verify"], false);
  assert.deepEqual(required(h1Opts).alpn, ["http/1.1"]);
  assert.equal(
    (await uriExtra(h1Download)).downloadSettings.tlsSettings.fingerprint,
    "unsafe",
  );
  const defaultDownload = await create("Default download fingerprint", {
    downloadSettings: {
      ...download,
      tlsSettings: { serverName: "download.example.test" },
      xhttpSettings: { path: "/down" },
    },
  });
  assert.equal(
    required(
      (await readJson<ClashDocument>(await sub("clash", defaultDownload.name)))
        .proxies[0],
    )["xhttp-opts"]!["download-settings"]!["client-fingerprint"],
    "chrome",
  );
  const rawDownload = await create("Plain HTTP download", {
    downloadSettings: {
      ...download,
      security: "none",
      tlsSettings: undefined,
      xhttpSettings: { path: "/down" },
    },
  });
  const rawOpts = (
    await readJson<ClashDocument>(await sub("clash", rawDownload.name))
  ).proxies[0]!["xhttp-opts"]!["download-settings"];
  assert.equal(required(rawOpts).tls, false);
  assert.deepEqual(
    required(rawOpts).alpn,
    ["http/1.1"],
    "Plain Xray download uses HTTP/1.1, not h2c",
  );

  const invalid = [
    {
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, allowInsecure: true },
      },
    },
    {
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, alpn: ["http/1.1"] },
      },
    },
    JSON.parse('{"headers":{"__proto__":"must-not-be-dropped"}}'),
    { unsupported: true },
    { downloadSettings: { ...download, privateKey: "DO-NOT-PUBLISH" } },
    { headers: { Host: "bad.example.test" } },
    { headers: { Connection: "upgrade" } },
    { headers: { "X-Test": "safe\r\nInjected: invalid" } },
    { headers: { "X-Test": "first", "x-test": "second" } },
    { headers: { "Content-Type": "application/x" } },
    { headers: { "X-Padding": "override" } },
    { headers: { Referer: "https://overridden.example.test/" } },
    { headers: { "bad key": "x" } },
    { headers: { "X-Test": "值" } },
    {
      headers: Object.fromEntries(
        Array.from({ length: 17 }, (_, i) => ["X-" + i, "v"]),
      ),
    },
    {
      headers: Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => ["X-" + i, "v".repeat(512)]),
      ),
    },
    { xPaddingBytes: "0-128" },
    { xPaddingBytes: "01" },
    { xPaddingBytes: "128-64" },
    { xPaddingBytes: 8193 },
    { scMaxEachPostBytes: 0 },
    { scMinPostsIntervalMs: 60001 },
    { scMaxBufferedPosts: 0 },
    { scStreamUpServerSecs: "3601" },
    { xmux: { maxConcurrency: "1-4", maxConnections: 2 } },
    { xmux: { maxConnections: 1025 } },
    { xmux: { hKeepAlivePeriod: -2 } },
    { downloadSettings: { ...download, address: "https://download.test" } },
    { downloadSettings: { ...download, port: 0 } },
    { downloadSettings: { ...download, security: "reality" } },
    { downloadSettings: { ...download, tlsSettings: undefined } },
    { downloadSettings: { ...download, security: "none" } },
    {
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, privateKey: "DO-NOT-PUBLISH" },
      },
    },
    {
      downloadSettings: {
        ...download,
        tlsSettings: { ...download.tlsSettings, alpn: ["h3"] },
      },
    },
    {
      downloadSettings: {
        ...download,
        xhttpSettings: { path: "/x", downloadSettings: download },
      },
    },
    { downloadSettings: { ...download, xhttpSettings: { path: "/x\u0085" } } },
  ];
  const before = required(
    await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_server"),
  );
  for (const [index, bad] of invalid.entries())
    await h.api(base + "/save", 1, input("Rejected XHTTP " + index, bad), 422);
  for (const transport of [
    { kind: "ws", extra: { xPaddingBytes: 128 } },
    {
      kind: "xhttp",
      mode: "stream-one",
      extra: { downloadSettings: download },
    },
  ])
    await h.api(
      base + "/save",
      1,
      input("Rejected transport", {}, { protocol_settings: { transport } }),
      422,
    );
  assert.deepEqual(
    required(await h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_server")),
    before,
  );
  console.log(
    "✓ Invalid/oversized headers, ranges, TLS/private keys, recursion and conflicting modes reject atomically",
  );
} finally {
  await h.mf.dispose();
}
