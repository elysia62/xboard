import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { harness, A, U } from "./harness.mjs";
import { serveWorker, browserOptions } from "./worker-server.mjs";
import {
  initSync,
  normalize_subscription_template,
  generate_subscription,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const normalize = (format, syntax, source) =>
  JSON.parse(normalize_subscription_template(format, syntax, source));
const surge = `# Native profile
[General]
ipv6 = false
dns-server = 1.1.1.1, system
encrypted-dns-server = https://1.1.1.1/dns-query
proxy-test-url = https://example.test/check
internet-test-url = https://example.test/check
[Proxy]
DIRECT = direct
[Proxy Group]
PROXY = select, Auto, $nodes, DIRECT
Auto = url-test, $nodes, interval=600, tolerance=50
[Rule]
DOMAIN-SUFFIX,example.test,DIRECT
RULE-SET,https://example.test/rules.txt,REJECT
FINAL,PROXY
`;
const stash = `mode: rule
dns:
  nameserver: ["https://1.1.1.1/dns-query"]
  default-nameserver: [system]
  proxy-server-nameserver: [1.1.1.1]
  follow-rule: true
proxy-groups:
  - name: PROXY
    type: select
    proxies: [Auto, "$nodes", DIRECT]
  - name: Auto
    type: url-test
    proxies: ["$nodes"]
    interval: 600
    tolerance: 50
rule-providers:
  local:
    type: inline
    behavior: domain
    payload: ["+.example.test"]
  remote:
    behavior: ipcidr
    format: text
    url: https://example.test/rules.txt
rules:
  - RULE-SET,local,DIRECT
  - RULE-SET,remote,REJECT,no-resolve
  - MATCH,PROXY
`;
const fixtures = {
  surge: { syntax: "ini", source: surge },
  stash: { syntax: "yaml", source: stash },
};
const h = await harness(3, {}, { assets: process.argv.includes("--browser") });
const prefix = A + "/subscribe/template";
let browser, server;
try {
  await h.grant(2);
  for (const [id, name, protocol, group] of [
    [1, "Tokyo", "trojan", 1],
    [2, "VMess only", "vmess", 1],
    [3, "Other user private", "trojan", 2],
  ]) {
    await h.api(A + "/server/manage/save", 1, {
      id,
      name,
      type: protocol,
      host: "192.0.2.1",
      port: 443,
      server_port: 443,
      group_ids: [group],
      tags: [id === 1 ? "premium" : "standard"],
      protocol_settings: {
        tls: { enabled: true, server_name: "example.test" },
      },
    });
  }
  const user = await h.one("SELECT uuid,token FROM v2_user WHERE id=2");
  const nodes = await h.api(U + "/server/fetch", 2);
  const subscribe = (format, suffix = "", headers = {}) =>
    h.mf.dispatchFetch(
      `https://api.test/api/v1/client/subscribe?token=${user.token}&flag=${format}${suffix}`,
      { headers },
    );
  const rows = {};
  for (const [format, fixture] of Object.entries(fixtures)) {
    const content = normalize(format, fixture.syntax, fixture.source);
    assert.deepEqual(
      normalize(format, "json", JSON.stringify(content)),
      content,
    );
    await h.api(prefix + "/save", 2, { name: format, format, ...fixture }, 403);
    let row = await h.api(prefix + "/save", 1, {
      name: format,
      format,
      ...fixture,
    });
    assert.deepEqual(row.content, content);
    row = await h.api(prefix + "/activate", 1, {
      id: row.id,
      revision: row.revision,
      enabled: true,
    });
    rows[format] = row;
    const response = await subscribe(format);
    assert.equal(response.status, 200);
    const output = await response.text();
    const generated = JSON.parse(
      generate_subscription(
        JSON.stringify({
          format,
          credential: user.uuid,
          nodes,
          template: content,
        }),
      ),
    );
    assert.equal(output, generated.content);
    assert.equal(generated.count, format === "surge" ? 1 : 2);
    assert.ok(!output.includes("Other user private"));
    assert.ok(!output.includes("$nodes"));
    assert.ok(output.includes("Tokyo (1)"));
    if (format === "surge") {
      assert.ok(!output.includes("VMess only"));
      assert.match(
        output,
        /Auto = url-test, Tokyo \(1\), interval=600, tolerance=50/,
      );
      assert.ok(!output.includes("loglevel"));
      const hostile = { ...nodes[0], name: 'quoted" \\ // comment' };
      const safe = JSON.parse(
        generate_subscription(
          JSON.stringify({
            format,
            credential: user.uuid,
            nodes: [hostile],
            template: content,
          }),
        ),
      );
      assert.equal(safe.count, 1);
      assert.ok(!safe.content.includes('quoted"'));
      assert.ok(!safe.content.includes("\\"));
    } else {
      const parsed = JSON.parse(output);
      assert.equal(parsed["proxy-groups"][1].url, undefined);
      assert.equal(parsed["mixed-port"], undefined);
      assert.equal(parsed.tun, undefined);
      assert.deepEqual(parsed.dns, content.dns);
    }
    assert.equal(
      (
        await subscribe(format, "", {
          "if-none-match": response.headers.get("etag"),
        })
      ).status,
      304,
    );
    assert.equal((await subscribe(format, "&filter=missing")).status, 422);
    const updated = structuredClone(content);
    updated.rules.unshift("DOMAIN,changed.example.test,DIRECT");
    rows[format] = await h.api(prefix + "/save", 1, {
      id: row.id,
      revision: row.revision,
      name: format,
      format,
      content: updated,
    });
    await h.api(
      prefix + "/save",
      1,
      { id: row.id, revision: row.revision, name: format, format, content },
      409,
    );
    const changed = await subscribe(format, "", {
      "if-none-match": response.headers.get("etag"),
    });
    assert.equal(changed.status, 200);
    assert.match(await changed.text(), /changed.example.test/);
  }
  assert.equal(
    (await h.api(U + "/subscribe/templates", 2)).templates.length,
    2,
  );
  console.log(
    "✓ Surge INI / Stash YAML normalize, save, activate, generate with authorized compatible nodes; shared WASM parity and cache invalidation",
  );

  const before = await h.one(
    "SELECT value FROM revisions WHERE key='subscription_templates'",
  );
  const auditBefore = await h.one("SELECT COUNT(*) AS n FROM audit_log");
  const invalid = [
    ["surge", "ini", surge + "\n[MITM]\nenable = true"],
    [
      "surge",
      "ini",
      surge.replace(
        "DIRECT = direct",
        "Injected = trojan, bad.test, 443, password=secret",
      ),
    ],
    [
      "surge",
      "ini",
      surge.replace("ipv6 = false", "ipv6 = false\nipv6 = true"),
    ],
    ["surge", "ini", "#!MANAGED-CONFIG https://bad.test\n" + surge],
    [
      "surge",
      "ini",
      surge.replace("Auto = url-test, $nodes", "Auto = url-test, PROXY"),
    ],
    ["surge", "ini", surge.replace("FINAL,PROXY", "FINAL,DIRECT")],
    ["surge", "ini", surge.replace("ipv6 = false", "loglevel = notify")],
    [
      "surge",
      "ini",
      surge.replace(
        "interval=600",
        "url=https://example.test/test, interval=600",
      ),
    ],
    ["stash", "yaml", stash + "\ntun: {enable: true}"],
    [
      "stash",
      "yaml",
      stash + "\nproxies: [{name: Injected, password: secret}]",
    ],
    [
      "stash",
      "yaml",
      stash.replace(
        "    interval: 600",
        "    url: https://example.test/test\n    interval: 600",
      ),
    ],
    ["stash", "yaml", stash.replace("format: text", "format: mrs")],
    [
      "stash",
      "yaml",
      stash.replace(
        "proxy-server-nameserver: [1.1.1.1]",
        "nameserver: [system]",
      ),
    ],
    [
      "stash",
      "yaml",
      stash.replace("  proxy-server-nameserver: [1.1.1.1]\n", ""),
    ],
  ];
  for (const [format, syntax, source] of invalid) {
    assert.throws(() => normalize(format, syntax, source));
    await h.api(
      prefix + "/save",
      1,
      { name: "Invalid", format, syntax, source },
      422,
    );
  }
  for (const [format, syntax, source] of [
    ["surge", "yaml", stash],
    ["stash", "ini", surge],
  ]) {
    assert.throws(() => normalize(format, syntax, source));
    await h.api(
      prefix + "/save",
      1,
      { name: "Wrong syntax", format, syntax, source },
      422,
    );
  }
  assert.deepEqual(
    await h.one(
      "SELECT value FROM revisions WHERE key='subscription_templates'",
    ),
    before,
  );
  assert.deepEqual(
    await h.one("SELECT COUNT(*) AS n FROM audit_log"),
    auditBefore,
  );
  console.log(
    "✓ native syntax boundaries, embedded proxies, cycles, duplicate keys, unsupported fields and DNS recursion reject without mutations",
  );

  for (const format of ["surge", "stash"]) {
    const content = structuredClone(rows[format].content);
    content["proxy-groups"][1]["xboard-filter"] = {
      include: ["no matching node"],
    };
    let row = await h.api(prefix + "/save", 1, {
      id: rows[format].id,
      revision: rows[format].revision,
      name: format,
      format,
      content,
    });
    assert.equal((await subscribe(format)).status, 422);
    content["proxy-groups"][1]["xboard-fallback"] = ["DIRECT"];
    row = await h.api(prefix + "/save", 1, {
      id: row.id,
      revision: row.revision,
      name: format,
      format,
      content,
    });
    const response = await subscribe(format);
    assert.equal(response.status, 200);
    const output = await response.text();
    assert.ok(!output.includes("xboard-"));
    if (format === "surge") assert.match(output, /Auto = url-test, DIRECT,/);
    else
      assert.deepEqual(JSON.parse(output)["proxy-groups"][1].proxies, [
        "DIRECT",
      ]);
    await h.api(prefix + "/drop", 1, { id: row.id, revision: row.revision });
    const fallback = await subscribe(format);
    assert.equal(fallback.status, 200);
    assert.ok(!(await fallback.text()).includes("changed.example.test"));
  }
  console.log(
    "✓ empty groups fail, explicit fallback is retained, deleting active templates restores defaults for each format",
  );

  if (process.argv.includes("--browser")) {
    const { chromium, expect } = await import("@playwright/test");
    const errors = [];
    server = await serveWorker({
      worker: () => h.mf,
      allowedOrigin: "https://panel.test",
      onError: (e) => errors.push(String(e)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext();
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin
        ? route.continue()
        : route.abort(),
    );
    await context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.origin + "/admin/subscription-templates");
    for (const [format, fixture] of Object.entries(fixtures)) {
      await page.getByRole("button", { name: "创建模板", exact: true }).click();
      await page
        .getByLabel("模板名称", { exact: true })
        .fill("Browser " + format);
      await page.getByLabel("客户端格式", { exact: true }).selectOption(format);
      await page
        .getByLabel("输入语法", { exact: true })
        .selectOption(fixture.syntax);
      const editor = page.getByRole("textbox", {
        name: `模板 ${fixture.syntax.toUpperCase()}`,
        exact: true,
      });
      await expect(editor).toBeVisible();
      if (format === "surge") {
        const converted = await editor.inputValue();
        assert.ok(normalize(format, fixture.syntax, converted));
      }
      await editor.fill(fixture.source);
      await page
        .getByRole("button", { name: "校验并预览", exact: true })
        .click();
      await expect(page.getByLabel("模板预览", { exact: true })).toContainText(
        "Tokyo 示例",
      );
      await page.getByRole("button", { name: "保存模板", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const row = page
        .getByRole("row")
        .filter({ hasText: "Browser " + format });
      await row.getByRole("button", { name: "编辑", exact: true }).click();
      await expect(page.getByLabel("输入语法", { exact: true })).toHaveValue(
        "json",
      );
      assert.deepEqual(
        JSON.parse(
          await page
            .getByRole("textbox", { name: "模板 JSON", exact: true })
            .inputValue(),
        ),
        normalize(format, fixture.syntax, fixture.source),
      );
      if (format === "surge") {
        const jsonEditor = page.getByRole("textbox", {
          name: "模板 JSON",
          exact: true,
        });
        for (const mode of ["long-dns", "group-filter"]) {
          const candidate = normalize(format, fixture.syntax, fixture.source);
          if (mode === "long-dns")
            candidate.general["encrypted-dns-server"] = [1, 2, 3].map(
              (id) => `https://dns${id}.example.test/${"a".repeat(1500)}`,
            );
          else
            candidate["proxy-groups"][1]["xboard-filter"] = {
              include: ["premium"],
            };
          const source = JSON.stringify(candidate);
          normalize(format, "json", source);
          await jsonEditor.fill(source);
          await page
            .getByLabel("输入语法", { exact: true })
            .selectOption("ini");
          await expect(page.getByRole("alert")).toBeVisible();
          await expect(
            page.getByLabel("输入语法", { exact: true }),
          ).toHaveValue("json");
          await expect(jsonEditor).toHaveValue(source);
        }
        await jsonEditor.fill(
          JSON.stringify(normalize(format, fixture.syntax, fixture.source)),
        );
      }
      await page.getByRole("button", { name: "保存模板", exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await row.getByRole("button", { name: "启用", exact: true }).click();
      await page.getByRole("button", { name: "确认启用", exact: true }).click();
      await expect(row).toContainText("已启用");
    }
    const userContext = await browser.newContext();
    await userContext.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin
        ? route.continue()
        : route.abort(),
    );
    await userContext.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[1],
        url: server.origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const userPage = await userContext.newPage();
    userPage.on("pageerror", (e) => errors.push(e.message));
    await userPage.goto(server.origin + "/subscription");
    for (const format of ["surge", "stash"]) {
      await userPage
        .getByLabel("客户端格式", { exact: true })
        .selectOption(format);
      await expect(
        userPage.getByText(`当前模板：Browser ${format}`, { exact: false }),
      ).toBeVisible();
      await userPage
        .getByRole("button", { name: "生成预览", exact: true })
        .click();
      const expected = await subscribe(format);
      assert.equal(expected.status, 200);
      await expect(userPage.locator("pre.preview")).toHaveText(
        await expected.text(),
        { useInnerText: false },
      );
    }
    assert.deepEqual(errors, []);
    console.log(
      "✓ browser native editing, WASM preview and normalized reopen for Surge / Stash",
    );
  }
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
