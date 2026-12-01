import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { harness, A, U } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";
import {
  generate_subscription,
  validate_subscription_template,
  initSync,
} from "../packages/wasm/generated/browser/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL(
      "../packages/wasm/generated/browser/xboard_wasm_bg.wasm",
      import.meta.url,
    ),
  ),
});
const h = await harness(6, {}, { assets: process.argv.includes("--browser") }),
  prefix = A + "/subscribe/template";
const { run, one, api, request, grant } = h;
const clone = structuredClone;
const clash = {
  "proxy-groups": [
    { name: "PROXY", type: "select", proxies: ["Asia", "$nodes"] },
    {
      name: "Asia",
      type: "select",
      proxies: ["$nodes"],
      "xboard-filter": { include: ["premium"] },
      "xboard-fallback": ["DIRECT"],
    },
  ],
  "rule-providers": {
    local: { type: "inline", behavior: "domain", payload: ["+.example.test"] },
  },
  rules: ["RULE-SET,local,DIRECT", "MATCH,PROXY"],
};
const sing = {
  outbounds: [
    { type: "selector", tag: "PROXY", outbounds: ["Asia", "$nodes"] },
    {
      type: "selector",
      tag: "Asia",
      outbounds: ["$nodes"],
      "xboard-filter": { include: ["premium"] },
      "xboard-fallback": ["direct"],
    },
    { type: "direct", tag: "direct" },
  ],
  route: {
    rule_set: [
      {
        type: "inline",
        tag: "local",
        rules: [{ domain_suffix: ["example.test"] }],
      },
    ],
    rules: [
      { rule_set: ["local"], action: "route", outbound: "direct" },
      { domain: ["ads.example.test"], action: "reject" },
    ],
    final: "PROXY",
  },
};
let workerServer, browser;
try {
  await grant(2);
  for (const [id, name, protocol, group] of [
    [1, "Hong Kong", "vmess", 1],
    [2, "Tokyo", "trojan", 1],
    [3, "Other user's private node", "vmess", 2],
    [4, "Naive", "naive", 1],
  ]) {
    await api(A + "/server/manage/save", 1, {
      id,
      name,
      type: protocol,
      host: "127.0.0.1",
      port: 30000 + id,
      server_port: 30000 + id,
      group_ids: [group],
      tags: [id === 1 ? "premium" : "standard"],
      protocol_settings: {
        tls: { enabled: true, server_name: "example.test" },
      },
    });
  }
  await api(prefix + "/fetch", 0, undefined, 401);
  await api(prefix + "/fetch", 2, undefined, 403);
  assert.deepEqual((await api(U + "/subscribe/templates", 2)).templates, []);
  const before = (
    await one("SELECT value FROM revisions WHERE key='subscription_templates'")
  ).value;
  const create = (name, format, content) =>
    api(prefix + "/save", 1, { name, format, content });
  let a = await create("Main Clash", "clash", clash),
    b = await create("Main Sing-box", "sing_box", sing);
  assert.equal(a.enabled, 0);
  assert.equal(a.revision, 1);
  await api(
    prefix + "/save",
    1,
    { name: "Main Clash", format: "clash", content: clash },
    409,
  );
  assert.ok(
    (
      await one(
        "SELECT value FROM revisions WHERE key='subscription_templates'",
      )
    ).value > before,
  );
  a = await api(prefix + "/activate", 1, {
    id: a.id,
    revision: a.revision,
    enabled: true,
  });
  b = await api(prefix + "/activate", 1, {
    id: b.id,
    revision: b.revision,
    enabled: true,
  });
  console.log("✓ admin-only bounded template CRUD and atomic activation");

  const savedAudit = (
    await one(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'subscribe.template.%'",
    )
  ).n;
  for (const [format, base, change] of [
    [
      "clash",
      clash,
      (t) => (t.proxies = [{ name: "Injected", password: "secret" }]),
    ],
    [
      "clash",
      clash,
      (t) => (t["proxy-groups"][0].proxies = ["PROXY", "$nodes"]),
    ],
    [
      "clash",
      clash,
      (t) => (t.rules = ["DOMAIN,example.test,Missing", "MATCH,PROXY"]),
    ],
    [
      "clash",
      clash,
      (t) => (t["proxy-groups"][0].proxies = ["$nodes", "$nodes"]),
    ],
    [
      "clash",
      clash,
      (t) =>
        (t["proxy-providers"] = {
          external: { url: "https://example.test/credentials" },
        }),
    ],
    ["clash", clash, (t) => (t["external-controller"] = "0.0.0.0:9090")],
    [
      "clash",
      clash,
      (t) => (t.rules = Array(1001).fill("DOMAIN,example.test,PROXY")),
    ],
    [
      "clash",
      clash,
      (t) =>
        (t["rule-providers"].local = {
          type: "http",
          behavior: "domain",
          url: "file:///etc/passwd",
        }),
    ],
    [
      "sing_box",
      sing,
      (t) => {
        t.outbounds[2] = {
          type: "selector",
          tag: "direct",
          outbounds: ["$nodes"],
        };
      },
    ],
    [
      "sing_box",
      sing,
      (t) =>
        t.outbounds.push({
          type: "socks",
          tag: "extra",
          server: "127.0.0.1",
          server_port: 9999,
        }),
    ],
    [
      "sing_box",
      sing,
      (t) =>
        (t.route.rules = [
          { domain: ["a.test"], action: "route", outbound: "missing" },
        ]),
    ],
    [
      "sing_box",
      sing,
      (t) =>
        (t.experimental = {
          clash_api: { external_controller: "0.0.0.0:9090" },
        }),
    ],
    [
      "sing_box",
      sing,
      (t) =>
        (t.inbounds = [
          {
            type: "mixed",
            tag: "public",
            listen: "0.0.0.0",
            listen_port: 7890,
          },
        ]),
    ],
  ]) {
    const content = clone(base);
    change(content);
    await api(prefix + "/save", 1, { name: "Invalid", format, content }, 422);
    assert.throws(() =>
      validate_subscription_template(format, JSON.stringify(content)),
    );
  }
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'subscribe.template.%'",
      )
    ).n,
    savedAudit,
  );
  const updates = await Promise.all(
    ["Concurrent A", "Concurrent B"].map((name) =>
      request(prefix + "/save", 1, {
        id: a.id,
        revision: a.revision,
        name,
        format: a.format,
        content: clash,
      }),
    ),
  );
  assert.deepEqual(updates.map((r) => r.status).sort(), [200, 409]);
  a = await api(prefix + "/fetch?id=" + a.id, 1);
  let c = await create("Alternative Clash", "clash", clash);
  c = await api(prefix + "/activate", 1, {
    id: c.id,
    revision: c.revision,
    enabled: true,
  });
  await api(
    prefix + "/activate",
    1,
    { id: a.id, revision: a.revision, enabled: true },
    409,
  );
  assert.equal(
    (await api(U + "/subscribe/templates", 2)).templates.find(
      (t) => t.format === "clash",
    ).id,
    c.id,
  );
  a = await api(prefix + "/fetch?id=" + a.id, 1);
  a = await api(prefix + "/activate", 1, {
    id: a.id,
    revision: a.revision,
    enabled: true,
  });
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM v2_subscribe_templates WHERE format='clash' AND enabled=1",
      )
    ).n,
    1,
  );
  console.log(
    "✓ rejected unsafe/unsupported templates, concurrent edits and stale activation cannot overwrite active selection",
  );

  const user = await one("SELECT token,uuid FROM v2_user WHERE id=2"),
    nodes = await api(U + "/server/fetch", 2);
  const subscribe = async (format, params = "", headers = {}) =>
    h.mf.dispatchFetch(
      "https://api.test/api/v1/client/subscribe?token=" +
        user.token +
        "&flag=" +
        format +
        params,
      { headers },
    );
  let generated = {};
  for (const format of ["clash", "sing_box"]) {
    const response = await subscribe(format);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const output = await response.text(),
      tpl = (await api(U + "/subscribe/templates", 2)).templates.find(
        (t) => t.format === format,
      );
    const preview = JSON.parse(
      generate_subscription(
        JSON.stringify({
          format,
          credential: user.uuid,
          nodes,
          template: tpl.content,
        }),
      ),
    );
    assert.equal(output, preview.content);
    assert.ok(!output.includes("Other user's private node"));
    assert.ok(!output.includes("$nodes"));
    assert.ok(!output.includes("xboard-filter"));
    const parsed = JSON.parse(output);
    generated[format] = parsed;
    const groups =
      format === "clash" ? parsed["proxy-groups"] : parsed.outbounds;
    assert.deepEqual(
      groups.find((g) => (g.name ?? g.tag) === "Asia")[
        format === "clash" ? "proxies" : "outbounds"
      ],
      ["Hong Kong (1)"],
    );
    const again = await subscribe(format, "", {
      "if-none-match": response.headers.get("etag"),
    });
    assert.equal(again.status, 304);
    const filtered = await subscribe(format, "&exclude=premium");
    assert.equal(filtered.status, 200);
    const fp = await filtered.json();
    assert.deepEqual(
      (format === "clash" ? fp["proxy-groups"] : fp.outbounds).find(
        (g) => (g.name ?? g.tag) === "Asia",
      )[format === "clash" ? "proxies" : "outbounds"],
      [format === "clash" ? "DIRECT" : "direct"],
    );
  }
  assert.equal(generated.clash.proxies.length, 2);
  assert.equal(
    generated.sing_box.outbounds.filter((n) => n.type === "naive").length,
    1,
  );
  const stale = await subscribe("clash"),
    etag = stale.headers.get("etag");
  await stale.text();
  const edited = clone(clash);
  edited.rules.unshift("DOMAIN,news.example.test,PROXY");
  a = await api(prefix + "/save", 1, {
    id: a.id,
    revision: a.revision,
    name: a.name,
    format: "clash",
    content: edited,
  });
  const changed = await subscribe("clash", "", { "if-none-match": etag });
  assert.equal(changed.status, 200);
  assert.ok((await changed.text()).includes("news.example.test"));
  const empty = clone(clash);
  delete empty["proxy-groups"][1]["xboard-fallback"];
  empty["proxy-groups"][1]["xboard-filter"] = { include: ["never-found"] };
  a = await api(prefix + "/save", 1, {
    id: a.id,
    revision: a.revision,
    name: a.name,
    format: "clash",
    content: empty,
  });
  assert.equal((await subscribe("clash")).status, 422);
  a = await api(prefix + "/save", 1, {
    id: a.id,
    revision: a.revision,
    name: a.name,
    format: "clash",
    content: clash,
  });
  await run("UPDATE v2_user SET banned=1 WHERE id=2");
  assert.equal((await subscribe("clash")).status, 403);
  await run("UPDATE v2_user SET banned=0 WHERE id=2");
  await run("UPDATE v2_user SET token=lower(hex(randomblob(32))) WHERE id=2");
  assert.equal((await subscribe("clash")).status, 403);
  await run("UPDATE v2_user SET token=? WHERE id=2", user.token);
  console.log(
    "✓ Worker/browser WASM parity, authorized capability-filtered nodes, explicit empty-group fallback, revision cache bust and token revocation",
  );

  const remote = clone(clash);
  remote["rule-providers"].local = {
    type: "http",
    behavior: "domain",
    format: "yaml",
    url: "https://rules.example.test/list.yaml?version=1",
    path: "./rules/local.yaml",
    interval: 3600,
  };
  a = await api(prefix + "/save", 1, {
    id: a.id,
    revision: a.revision,
    name: a.name,
    format: "clash",
    content: remote,
  });
  assert.equal((await subscribe("clash")).status, 200); // Harness throws on every external fetch.
  a = await api(prefix + "/save", 1, {
    id: a.id,
    revision: a.revision,
    name: a.name,
    format: "clash",
    content: clash,
  });
  if (process.argv.includes("--clients")) {
    assert.ok(
      process.env.SING_BOX_BIN && process.env.MIHOMO_BIN,
      "Set official SING_BOX_BIN and MIHOMO_BIN",
    );
    const temp = await mkdtemp(join(tmpdir(), "xboard-template-clients-"));
    try {
      // Naive requires libcronet; existing protocol regression covers it. Templates need only these two native fixture proxies.
      for (const [format, bin, args] of [
        ["clash", process.env.MIHOMO_BIN, ["-t", "-f"]],
        ["sing_box", process.env.SING_BOX_BIN, ["check", "-c"]],
      ]) {
        const nativeTemplate = clone(format === "clash" ? clash : sing);
        if (format === "clash") {
          nativeTemplate["proxy-groups"].push({
            name: "Auto",
            type: "url-test",
            proxies: ["$nodes"],
            url: "https://example.test/generate_204",
            interval: 300,
            tolerance: 50,
            lazy: true,
          });
          nativeTemplate["proxy-groups"][0].proxies.unshift("Auto");
          nativeTemplate["rule-providers"].classical = {
            type: "inline",
            behavior: "classical",
            payload: ["DOMAIN-SUFFIX,example.test", "IP-CIDR,192.0.2.0/24"],
          };
          nativeTemplate.rules.unshift("RULE-SET,classical,DIRECT");
        } else {
          nativeTemplate.outbounds.push({
            type: "urltest",
            tag: "Auto",
            outbounds: ["$nodes"],
            url: "https://example.test/generate_204",
            interval: "5m",
            tolerance: 50,
            idle_timeout: "30m",
          });
          nativeTemplate.outbounds[0].outbounds.unshift("Auto");
          nativeTemplate.outbounds[0].default = "Auto";
          nativeTemplate.route.rules.unshift({
            type: "logical",
            mode: "or",
            rules: [{ ip_is_private: true }, { port: [53] }],
            action: "route",
            outbound: "direct",
          });
        }
        const profile = JSON.parse(
          generate_subscription(
            JSON.stringify({
              format,
              credential: user.uuid,
              nodes: nodes.filter((n) => n.protocol !== "naive"),
              template: nativeTemplate,
            }),
          ),
        ).content;
        const path = join(temp, format + ".json");
        await writeFile(path, profile);
        const result = spawnSync(bin, [...args, path], {
          cwd: temp,
          encoding: "utf8",
          timeout: 20000,
          env: { ...process.env },
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
    console.log(
      "✓ generated templates accepted by official Mihomo and Sing-box binaries without remote rule sources",
    );
  }
  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test");
    const errors = [];
    workerServer = await serveWorker({
      worker: () => h.mf,
      allowedOrigin: "https://panel.test",
      onError: (error) => errors.push(String(error)),
    });
    const adminOrigin = workerServer.origin,
      userOrigin = workerServer.origin;
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext();
    let releaseWasm;
    let heldWasm = false;
    const wasmGate = new Promise((resolve) => {
      releaseWasm = resolve;
    });
    const guard = async (route) => {
      const u = new URL(route.request().url());
      if ([adminOrigin, userOrigin].includes(u.origin)) {
        if (u.pathname.endsWith(".wasm")) {
          heldWasm = true;
          await wasmGate;
        }
        await route.continue();
      } else await route.abort();
    };
    await context.route("**/*", guard);
    await context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0],
        url: adminOrigin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
    const artifacts = fileURLToPath(
      new URL("../build/template-browser/", import.meta.url),
    );
    await mkdir(artifacts, { recursive: true });
    const page = await context.newPage();
    await page.goto(adminOrigin + "/admin/subscription-templates");
    await expect(
      page.getByRole("heading", { name: "订阅模板", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "创建模板", exact: true }).click();
    await page.getByLabel("模板名称").fill("Browser template");
    await page.getByRole("button", { name: "校验并预览", exact: true }).click();
    try {
      await expect.poll(() => heldWasm).toBe(true);
      await expect(page.getByLabel("模板名称")).toBeDisabled();
      await expect(page.getByLabel("模板 JSON")).toBeDisabled();
    } finally {
      releaseWasm();
    }
    await expect(
      page.getByText("校验通过，已使用两条示例线路生成配置。"),
    ).toBeVisible();
    await expect(page.getByLabel("模板预览")).toContainText(
      "Hong Kong 示例 (1)",
    );
    await page.getByLabel("模板预览").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(artifacts, "admin-template-preview.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "保存模板", exact: true }).click();
    let row = page.getByRole("row").filter({ hasText: "Browser template" });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "启用", exact: true }).click();
    await page.getByRole("button", { name: "确认启用", exact: true }).click();
    await expect(row).toContainText("已启用");
    await page.screenshot({
      path: join(artifacts, "admin-templates.png"),
      fullPage: true,
    });
    const userContext = await browser.newContext();
    await userContext.route("**/*", guard);
    userContext.on("page", (p) =>
      p.on("pageerror", (e) => errors.push(e.message)),
    );
    await userContext.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[1],
        url: userOrigin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const userPage = await userContext.newPage();
    await userPage.goto(userOrigin + "/subscription");
    await expect(
      userPage.getByText(/当前模板：Browser template/),
    ).toBeVisible();
    await userPage
      .getByRole("button", { name: "生成预览", exact: true })
      .click();
    await expect(userPage.locator("pre.preview")).toContainText(
      "RULE-SET,local,DIRECT",
    );
    await userPage.evaluate(() => window.scrollTo(0, 0));
    await userPage.screenshot({
      path: join(artifacts, "user-template-preview.png"),
      fullPage: true,
    });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByLabel("模板名称").fill("Browser edited template");
    await page.getByRole("button", { name: "保存模板", exact: true }).click();
    row = page.getByRole("row").filter({ hasText: "Browser edited template" });
    await expect(row).toContainText("已启用");
    await row.getByRole("button", { name: "停用", exact: true }).click();
    await page.getByRole("button", { name: "确认停用", exact: true }).click();
    await expect(row).toContainText("草稿");
    await row.getByRole("button", { name: "删除", exact: true }).click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(row).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log(
      "✓ real browser template create/preview/activate/delete and subscriber WebWorker preview against private workerd D1",
    );
  }
  const current = await api(prefix + "/fetch?id=" + a.id, 1);
  await api(prefix + "/drop", 1, {
    id: current.id,
    revision: current.revision,
  });
  const defaultResponse = await subscribe("clash");
  assert.equal(defaultResponse.status, 200);
  assert.deepEqual((await defaultResponse.json()).rules, ["MATCH,PROXY"]);
  await assert.rejects(() =>
    run(
      "INSERT INTO v2_subscribe_templates(name,format,content) VALUES('Bad','surge','{}')",
    ),
  );
  const count = (await one("SELECT COUNT(*) AS n FROM v2_subscribe_templates"))
    .n;
  await h.db.batch(
    Array.from({ length: 99 - count }, (_, i) =>
      h.db
        .prepare(
          "INSERT INTO v2_subscribe_templates(name,format,content) VALUES(?,'clash',?)",
        )
        .bind("Bound " + i, JSON.stringify(clash)),
    ),
  );
  const bounded = await Promise.all(
    ["Bound final A", "Bound final B"].map((name) =>
      request(prefix + "/save", 1, { name, format: "clash", content: clash }),
    ),
  );
  assert.deepEqual(bounded.map((r) => r.status).sort(), [200, 409]);
  assert.equal(
    (await one("SELECT COUNT(*) AS n FROM v2_subscribe_templates")).n,
    100,
  );
  console.log(
    "✓ concurrent final template creation cannot exceed the D1 table bound",
  );
  console.log("Subscription template tests passed.");
} finally {
  await browser?.close();
  await workerServer?.close();
  await h.dispose();
}
