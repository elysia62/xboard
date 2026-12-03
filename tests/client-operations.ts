import type { ApiEnvelope } from "./test-types.ts";
import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness, A, U } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const h = await harness(6, {}, { assets: process.argv.includes("--browser") });
let browser: import("@playwright/test").Browser | undefined,
  server: Awaited<ReturnType<typeof serveWorker>> | undefined;
try {
  const { app_url, ...current } = await h.api<
    import("@xboard/contracts").AppConfig & { app_url: string }
  >(A + "/app/fetch", 1);
  assert.equal(app_url, "https://api.test");
  await h.api<import("@xboard/contracts").AppConfig & { app_url: string }>(
    A + "/app/fetch",
    2,
    undefined,
    403,
  );
  const config = {
    ...current,
    app_name: "Client regression",
    windows: {
      version: "1.2.3",
      download_url: "https://downloads.example.test/client.exe",
    },
  };
  const saved = await h.api<
    import("@xboard/contracts").AppConfig & { app_url: string }
  >(A + "/app/save", 1, config);
  assert.equal(saved.revision, current.revision + 1);
  await h.api<import("@xboard/contracts").AppConfig & { app_url: string }>(
    A + "/app/save",
    1,
    config,
    409,
  );
  await h.api<import("@xboard/contracts").AppConfig & { app_url: string }>(
    A + "/app/save",
    1,
    { ...saved, logo: "javascript:alert(1)" },
    422,
  );
  assert.equal(
    required(
      await h.one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action='app.save'",
      ),
    ).n,
    1,
  );
  await h.grant(2);
  const user = await h.one<{ token: string; uuid: string }>(
    "SELECT token,uuid FROM v2_user WHERE id=2",
  );
  let response = await h.mf.dispatchFetch(
    "https://api.test/api/v2/client/app/getConfig?token=" +
      required(user).token,
  );
  const app = (
    (await response.json()) as ApiEnvelope<{
      app_info: { app_name: string; app_url: string };
      business_rules: { max_login_attempts: number };
      features: Record<string, boolean>;
    }>
  ).data;
  assert.equal(app.app_info.app_name, "Client regression");
  assert.ok(!Object.hasOwn(app.business_rules, "subscription_reminder_days"));
  assert.equal(app.app_info.app_url, "https://api.test");
  assert.equal(app.business_rules.max_login_attempts, 10);
  assert.ok(!JSON.stringify(app).includes(required(user).uuid));
  assert.ok(!Object.hasOwn(app.features, "enable_invite_system"));
  response = await h.mf.dispatchFetch(
    "https://api.test/api/v2/client/app/getVersion?token=" +
      required(user).token,
    { headers: { "user-agent": "tidalab/4.0.0 Win64" } },
  );
  assert.deepEqual(
    (
      (await response.json()) as ApiEnvelope<{
        version: string;
        download_url: string;
      }>
    ).data,
    config.windows,
  );
  response = await h.mf.dispatchFetch(
    "https://api.test/api/v2/client/app/getVersion?token=bad",
  );
  assert.equal(response.status, 403);
  const basic = {
    name: "native format",
    type: "vmess",
    host: "edge.example.test",
    port: 443,
    server_port: 1443,
    group_ids: [1],
    protocol_settings: {
      tls: { enabled: true, server_name: "cdn.example.test" },
      transport: { kind: "ws", path: "/socket", host: "cdn.example.test" },
    },
  };
  await h.api(A + "/server/manage/save", 1, basic);
  for (const target of [
    "loon",
    "stash",
    "surfboard",
    "shadowrocket",
  ] as const) {
    response = await h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?token=" +
        required(user).token +
        "&flag=" +
        target,
    );
    assert.equal(response.status, 200, await response.clone().text());
    if (target === "stash")
      assert.match(
        required(response.headers.get("content-disposition")),
        /\.yaml"$/,
      );
    const text = await response.text();
    if (target === "stash")
      assert.equal(
        required(
          (JSON.parse(text) as { proxies: { type: string }[] }).proxies[0],
        ).type,
        "vmess",
      );
    else if (target === "shadowrocket")
      assert.ok(Buffer.from(text, "base64").toString().startsWith("vmess://"));
    else assert.ok(text.includes("vmess"));
    const ua = await h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?token=" + required(user).token,
      { headers: { "user-agent": target + "/1.0" } },
    );
    assert.equal(
      await ua.text(),
      text,
      "UA chooses dedicated format " + target,
    );
  }
  console.log(
    "✓ client metadata requires token, guards revision/URLs, excludes commercial features; four native formats and UA selection pass",
  );
  for (const [type, endpoint] of [
    ["trojan", "TrojanTidalab"],
    ["shadowsocks", "ShadowsocksTidalab"],
  ] as const) {
    await h.api(A + "/server/manage/save", 1, {
      ...basic,
      name: type,
      type,
      protocol_settings:
        type === "trojan"
          ? { tls: { enabled: true, server_name: "tls.example.test" } }
          : { cipher: "aes-128-gcm" },
    });
    const node = await h.one<{ id: number }>(
      "SELECT id FROM v2_server WHERE name=?",
      type,
    );
    const path = "https://api.test/api/v1/server/" + endpoint,
      query = "?node_id=" + required(node).id + "&token=" + h.nodeToken;
    assert.equal(
      (
        await h.mf.dispatchFetch(path + "/user" + query, {
          headers: { Authorization: "Bearer wrong-node-token-value" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await h.mf.dispatchFetch(
          path + "/user" + query + "&node_id=" + required(node).id,
        )
      ).status,
      422,
    );
    const read = await h.mf.dispatchFetch(path + "/user" + query);
    assert.equal(read.status, 200, await read.clone().text());
    const entry = required(
      (
        (await read.json()) as ApiEnvelope<
          { trojan_user?: { password: string }; secret?: string }[]
        >
      ).data[0],
    );
    assert.equal(
      type === "trojan" ? required(entry.trojan_user).password : entry.secret,
      required(user).uuid,
    );
    await h.run(
      "UPDATE node_status SET last_seen_at=0 WHERE node_id=?",
      required(node).id,
    );
    assert.equal(
      (
        await h.mf.dispatchFetch(path + "/user" + query, {
          headers: { "If-None-Match": required(read.headers.get("etag")) },
        })
      ).status,
      304,
    );
    assert.ok(
      required(
        await h.one<{ last_seen_at: number }>(
          "SELECT last_seen_at FROM node_status WHERE node_id=?",
          required(node).id,
        ),
      ).last_seen_at > 0,
      "A conditional user-list read refreshes the legacy node heartbeat",
    );
    const report = randomUUID(),
      payload = [{ user_id: 2, u: 10, d: 20 }];
    for (let i = 0; i < 2; i++) {
      const submit = await h.mf.dispatchFetch(path + "/submit" + query, {
        method: "POST",
        headers: { "content-type": "application/json", "x-report-id": report },
        body: JSON.stringify(payload),
      });
      assert.equal(submit.status, 200, await submit.clone().text());
      assert.deepEqual(await submit.json(), { ret: 1, msg: "ok" });
    }
    if (type === "trojan") {
      const legacy = (await (
        await h.mf.dispatchFetch(path + "/config" + query + "&local_port=10000")
      ).json()) as { api: { api_port: number }; local_port: number };
      assert.equal(legacy.api.api_port, 10000);
      assert.equal(legacy.local_port, 1443);
    }
  }
  assert.deepEqual(
    await h.one<{ u: number; d: number }>("SELECT u,d FROM v2_user WHERE id=2"),
    {
      u: 20,
      d: 40,
    },
  );
  await h.api(U + "/resetSecurity", 2, {});
  assert.equal(
    (
      await h.mf.dispatchFetch(
        "https://api.test/api/v2/client/app/getConfig?token=" +
          required(user).token,
      )
    ).status,
    403,
  );
  console.log(
    "✓ Tidalab adapters share user grants, ETag, atomic traffic deduplication; subscription revocation blocks client metadata",
  );
  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test");
    server = await serveWorker({
      worker: () => h.mf,
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === required(server).origin
        ? route.continue()
        : route.abort(),
    );
    await context.addCookies([
      {
        name: "xboard_session",
        value: required(h.tokens[0]),
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const page = await context.newPage(),
      errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server.origin + "/admin/config/system/app");
    await expect(
      page.getByRole("heading", { name: "APP设置", exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("Windows版本")).toHaveAccessibleDescription(
      "Windows客户端当前版本号",
    );
    await expect(
      page.getByLabel("Android下载地址"),
    ).toHaveAccessibleDescription("Android客户端下载链接");
    await page.getByLabel("macOS版本", { exact: true }).fill("2.0.0");
    await expect
      .poll(
        async () =>
          (
            await h.api<
              import("@xboard/contracts").AppConfig & { app_url: string }
            >(A + "/app/fetch", 1)
          ).macos,
      )
      .toEqual({ version: "2.0.0", download_url: "" });
    await page.getByLabel("应用名称").fill("Browser Client");
    await expect(
      page.getByRole("status").filter({ hasText: "已自动保存" }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("应用名称")).toHaveValue("Browser Client");
    assert.deepEqual(errors, []);
    console.log(
      "✓ client application page persists metadata through the unified Worker",
    );
  }
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
