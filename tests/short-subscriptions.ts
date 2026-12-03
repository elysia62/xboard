import type { RequestInit } from "miniflare";
import { required } from "./test-types.ts";
import type { SubscribeInfo } from "@xboard/api-client";
import {
  openQuickSubscription,
  deliveredSubscription,
} from "./browser-subscription.ts";
import assert from "node:assert/strict";
import { harness, A, U } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const withBrowser = process.argv.includes("--browser");
const responseHeaders = [
  "content-type",
  "content-disposition",
  "etag",
  "subscription-userinfo",
  "profile-update-interval",
  "x-subscription-skipped",
  "x-subscription-template-revision",
  "cache-control",
  "referrer-policy",
  "x-content-type-options",
  "x-frame-options",
];
const templateFor = (format: string) =>
  format === "sing_box"
    ? {
        outbounds: [
          { type: "selector", tag: "PROXY", outbounds: ["$nodes"] },
          { type: "direct", tag: "direct" },
        ],
        route: {
          rules: [
            {
              domain: ["short-template.example"],
              action: "route",
              outbound: "direct",
            },
          ],
          final: "PROXY",
        },
      }
    : {
        ...(format === "surge" ? { general: {} } : {}),
        "proxy-groups": [
          { name: "PROXY", type: "select", proxies: ["$nodes"] },
        ],
        rules: [
          "DOMAIN,short-template.example,DIRECT",
          format === "surge" ? "FINAL,PROXY" : "MATCH,PROXY",
        ],
      };

for (const prefix of ["s", "feed"] as const) {
  const h = await harness(
    4,
    {},
    {
      assets: true,
      site: {
        subscribe_path: prefix,
      },
    },
  );
  let browser: import("@playwright/test").Browser | undefined,
    server: Awaited<ReturnType<typeof serveWorker>> | undefined;
  const fetch = (path: string, init: RequestInit = {}) =>
    h.mf.dispatchFetch("https://api.test" + path, init);
  const short = (token: string, query = "") =>
    `/${prefix}/${token}${query ? "?" + query : ""}`;
  const long = (token: string, query = "") =>
    `/api/v1/client/subscribe?token=${token}${query ? "&" + query : ""}`;
  async function failure(path: string, status: number, init: RequestInit = {}) {
    const response = await fetch(path, init);
    assert.equal(
      response.status,
      status,
      `Expected ${status} from ${new URL(path, "https://api.test").pathname.replace(/[a-f0-9]{32,64}/gi, "<token>")}`,
    );
    assert.equal(response.headers.get("location"), null);
    assert.match(required(response.headers.get("cache-control")), /no-store/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const text = await response.text();
    assert.ok(
      !text.includes("<!doctype"),
      "Subscription errors must not return the SPA",
    );
    for (const token of ["a".repeat(32), "b".repeat(64)] as const)
      assert.ok(!text.includes(token));
    if (init.method === "HEAD") assert.equal(text, "");
    else {
      const error = (JSON.parse(text) as { error: { request_id: string } })
        .error;
      assert.equal(error.request_id, response.headers.get("x-request-id"));
    }
    return response;
  }
  async function equivalent(
    token: string,
    query = "",
    headers: Record<string, string> = {},
  ) {
    const a = await fetch(short(token, query), { headers });
    const content = await a.text();
    assert.equal(a.status, 200, "short subscription status");
    const b = await fetch(long(token, query), { headers });
    const longContent = await b.text();
    assert.equal(b.status, 200, "long subscription status");
    assert.equal(longContent, content);
    for (const header of responseHeaders)
      assert.equal(a.headers.get(header), b.headers.get(header), header);
    assert.equal(a.headers.get("cache-control"), "private, no-store");
    assert.equal(a.headers.get("referrer-policy"), "no-referrer");
    assert.equal(a.headers.get("location"), null);
    assert.ok(a.headers.get("x-request-id"));
    return { content, etag: a.headers.get("etag"), headers: a.headers };
  }
  try {
    await h.grant(2);
    await h.grant(3);
    await h.grant(4, { group_id: 2 });
    await h.run("UPDATE v2_user SET token=? WHERE id=2", "a".repeat(32));
    await h.run("UPDATE v2_user SET token=? WHERE id=3", "b".repeat(64));
    for (const [id, name, type, group, tag] of [
      [1, "Tokyo 日本", "trojan", 1, "premium"],
      [2, "Hong Kong", "shadowsocks", 1, "standard"],
      [3, "Private tenant", "trojan", 2, "private"],
    ] as const) {
      await h.api(A + "/server/manage/save", 1, {
        name,
        type,
        host: `node${id}.example.test`,
        port: 443,
        server_port: 1443,
        group_ids: [group],
        tags: [tag],
        protocol_settings:
          type === "trojan"
            ? { tls: { enabled: true, server_name: "example.test" } }
            : { cipher: "aes-128-gcm" },
      });
    }
    let user = await h.one<{
      token: string;
      uuid: string;
      config_version: number;
    }>("SELECT token,uuid,config_version FROM v2_user WHERE id=2");
    const other = await h.one<{ token: string; uuid: string }>(
      "SELECT token,uuid FROM v2_user WHERE id=3",
    );
    const privateUser = await h.one<{ token: string; uuid: string }>(
      "SELECT token,uuid FROM v2_user WHERE id=4",
    );
    const info = await h.api<SubscribeInfo>(U + "/getSubscribe", 2);
    assert.equal(
      info.subscribe_url,
      "https://api.test" + short(required(user).token),
    );
    assert.ok(!info.subscribe_url.includes("?"));
    const guide = await h.api<import("@xboard/api-client").KnowledgeArticle>(
      A + "/knowledge/save",
      1,
      {
        title: "Short subscription guide",
        category: "Setup",
        show: true,
        sort: 0,
        content:
          "{{subscribeUrl}}\n{{urlEncodeSubscribeUrl}}\n{{safeBase64SubscribeUrl}}",
      },
    );
    const article = await h.api<
      import("@xboard/api-client").PublishedKnowledgeArticle
    >(U + "/knowledge/fetch?id=" + guide.id, 2);
    assert.equal(
      article.body,
      [
        info.subscribe_url,
        encodeURIComponent(info.subscribe_url),
        Buffer.from(info.subscribe_url).toString("base64url"),
      ].join("\n"),
    );

    for (const format of [
      "clash",
      "sing_box",
      "surge",
      "stash",
      "base64",
      "shadowsocks",
    ] as const) {
      const result = await equivalent(required(user).token, "flag=" + format);
      assert.ok(!result.content.includes("Private tenant"));
    }
    const presentation = (enabled: boolean) =>
      h.api(A + "/config/save", 1, {
        show_info_to_server_enable: enabled,
        show_protocol_to_server_enable: enabled,
      });
    await presentation(true);
    const display = await equivalent(required(user).token, "flag=sing_box");
    const tags = (
      JSON.parse(display.content) as { outbounds: { tag: string }[] }
    ).outbounds.map((row) => row.tag);
    for (const text of [
      "剩余流量：",
      "距离下次重置剩余：",
      "套餐到期：",
    ] as const)
      assert.ok(tags.some((tag) => tag.startsWith("[trojan]" + text)));
    assert.ok(tags.some((tag) => tag.startsWith("[ss]Hong Kong")));
    assert.ok(!display.content.includes("Private tenant"));
    await h.run("UPDATE v2_user SET u=1000000 WHERE id=2");
    const changed = await fetch(short(required(user).token, "flag=sing_box"), {
      headers: { "If-None-Match": required(display.etag) },
    });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.get("etag"), display.etag);
    assert.match(await changed.text(), /剩余流量：976.56 KB/);
    const native = JSON.parse(
      (await equivalent(required(user).token, "flag=shadowsocks")).content,
    );
    assert.equal(native.servers.length, 1);
    assert.equal(native.servers[0].remarks, "[ss]Hong Kong");
    assert.equal(native.bytes_used, 1000000);
    await h.run("UPDATE v2_user SET u=0 WHERE id=2");
    await presentation(false);
    assert.ok(
      !(
        await equivalent(required(user).token, "flag=sing_box")
      ).content.includes("剩余流量："),
    );
    for (const [query, ua, canonical] of [
      ["format=sing-box", "", "sing_box"],
      ["flag=mihomo", "", "clashmeta"],
      ["flag=sip008", "", "shadowsocks"],
      ["", "Surge/6.0", "surge"],
      ["", "Stash/5.0", "stash"],
      ["", "sing-box/1.13", "sing_box"],
      ["flag=clash&format=surge", "Surge/6.0", "clash"],
    ] as const) {
      const result = await equivalent(required(user).token, query, {
        "user-agent": ua,
      });
      const expected = await fetch(
        long(required(user).token, "flag=" + canonical),
      );
      assert.equal(result.content, await expected.text());
    }
    const filtered = await equivalent(
      required(user).token,
      "flag=clash&filter=" +
        encodeURIComponent("日本|premium") +
        "&exclude=standard&types=trojan",
    );
    assert.deepEqual(
      (
        JSON.parse(filtered.content) as { proxies: { name: string }[] }
      ).proxies.map((p) => p.name),
      ["过滤掉1条线路", "Tokyo 日本 (1)"],
    );
    await failure(
      short(required(user).token, "flag=clash&filter=missing"),
      422,
    );
    await failure(
      short(required(user).token, "flag=clash&exclude=premium%7Cstandard"),
      422,
    );
    await failure(short(required(user).token, "flag=clash&types=naive"), 422);
    await failure(short(required(user).token, "flag=unknown"), 422);
    await failure(short(required(user).token, "types=unknown"), 422);
    console.log(
      `✓ /${prefix}: short/long format, aliases, UA, filters/types, knowledge URLs and response headers agree`,
    );

    const baseline = await equivalent(required(user).token, "flag=clash");
    for (const path of [
      short(required(user).token, "flag=clash"),
      long(required(user).token, "flag=clash"),
    ] as const) {
      const conditional = await fetch(path, {
        headers: { "if-none-match": required(baseline.etag) },
      });
      assert.equal(conditional.status, 304);
      assert.equal(await conditional.text(), "");
      for (const header of responseHeaders)
        assert.equal(
          conditional.headers.get(header),
          baseline.headers.get(header),
          header,
        );
      const head = await fetch(path, { method: "HEAD" });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), "");
      assert.equal(head.headers.get("etag"), baseline.etag);
    }
    const head304 = await fetch(short(required(user).token, "flag=clash"), {
      method: "HEAD",
      headers: { "if-none-match": required(baseline.etag) },
    });
    assert.equal(head304.status, 304);
    assert.equal(await head304.text(), "");
    const sibling = await equivalent(required(other).token, "flag=clash");
    assert.notEqual(sibling.etag, baseline.etag);
    assert.ok(sibling.content.includes(required(other).uuid));
    assert.ok(!sibling.content.includes(required(user).uuid));
    const privateProfile = await equivalent(
      required(privateUser).token,
      "flag=clash",
    );
    assert.deepEqual(
      (
        JSON.parse(privateProfile.content) as { proxies: { name: string }[] }
      ).proxies.map((p) => p.name),
      ["Private tenant (3)"],
    );
    for (const query of [
      "token=" + required(user).token,
      "token=" + required(other).token,
      "token=",
      "token=x&token=y",
      "%74oken=" + required(other).token,
    ] as const) {
      await failure(short(required(user).token, query), 422);
    }
    for (const path of [
      `/${prefix}`,
      `/${prefix}/`,
      `/${prefix}/${required(user).token}/extra`,
      `/${prefix}/${required(user).token}/`,
    ] as const)
      await failure(path, 404);
    for (const token of [
      "bad",
      "g".repeat(32),
      "f".repeat(31),
      "f".repeat(65),
      "f".repeat(32),
      "%61" + required(required(user).token.slice(1)),
      required(user).token + "%2f",
      required(user).token + "%5c",
      required(user).token + "%00",
      "%zz",
    ] as const) {
      await failure(short(token), 403);
    }
    await failure(short("invalid"), 403, {
      headers: {
        authorization: "Bearer " + h.tokens[1],
        cookie: "xboard_session=" + h.tokens[1],
      },
    });
    const method = await failure(short(required(user).token), 405, {
      method: "POST",
    });
    assert.equal(method.headers.get("allow"), "GET, HEAD");
    const preflight = await fetch(short(required(user).token), {
      method: "OPTIONS",
      headers: {
        origin: "https://api.test",
        "access-control-request-method": "GET",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers.get("access-control-allow-origin"),
      "https://api.test",
    );
    const cors = await fetch(short(required(user).token), {
      headers: { origin: "https://api.test" },
    });
    assert.equal(cors.status, 200);
    assert.equal(
      cors.headers.get("access-control-allow-origin"),
      "https://api.test",
    );
    assert.equal(
      (
        await fetch(short(required(user).token), {
          headers: { origin: "https://untrusted.test" },
        })
      ).headers.get("access-control-allow-origin"),
      null,
    );
    console.log(
      `✓ /${prefix}: token isolation, raw-path rejection, HEAD/304, POST/OPTIONS and CORS boundaries`,
    );

    // Authorization must precede both content-cache hits and conditional replies.
    for (const [set, restore] of [
      ["banned=1", "banned=0"],
      ["expired_at=unixepoch()-1", "expired_at=unixepoch()+432000"],
      ["u=transfer_enable,d=0", "u=0,d=0"],
    ] as const) {
      await h.run(`UPDATE v2_user SET ${set} WHERE id=2`);
      for (const path of [
        short(required(user).token, "flag=clash"),
        long(required(user).token, "flag=clash"),
      ] as const)
        await failure(path, 403, {
          headers: { "if-none-match": required(baseline.etag) },
        });
      await h.run(`UPDATE v2_user SET ${restore} WHERE id=2`);
    }
    await h.grant(2, { group_id: 2 });
    const moved = await fetch(short(required(user).token, "flag=clash"), {
      headers: { "if-none-match": required(baseline.etag) },
    });
    assert.equal(moved.status, 200);
    assert.deepEqual(
      ((await moved.json()) as { proxies: { name: string }[] }).proxies.map(
        (p) => p.name,
      ),
      ["Private tenant (3)"],
    );
    await h.grant(2);
    const sip = await equivalent(required(user).token, "flag=sip008");
    await h.run("UPDATE v2_user SET u=13,d=29 WHERE id=2");
    const usage = await fetch(short(required(user).token, "flag=sip008"), {
      headers: { "if-none-match": required(sip.etag) },
    });
    assert.equal(usage.status, 200);
    assert.notEqual(usage.headers.get("etag"), sip.etag);
    assert.equal(
      ((await usage.json()) as { bytes_used: number }).bytes_used,
      42,
    );
    const used = await equivalent(required(user).token, "flag=sip008");
    assert.equal(
      (JSON.parse(used.content) as { bytes_remaining: number }).bytes_remaining,
      2000000 - 42,
    );
    const usage304 = await fetch(short(required(user).token, "flag=clash"), {
      headers: { "if-none-match": required(baseline.etag) },
    });
    assert.equal(usage304.status, 304);
    assert.match(
      required(usage304.headers.get("subscription-userinfo")),
      /upload=13; download=29;/,
    );

    for (const format of ["clash", "sing_box", "surge", "stash"] as const) {
      const prior = await equivalent(required(user).token, "flag=" + format);
      let template = await h.api<
        import("@xboard/contracts").SubscriptionTemplate
      >(A + "/subscribe/template/save", 1, {
        name: "Short " + format,
        format,
        content: templateFor(format),
      });
      template = await h.api<import("@xboard/contracts").SubscriptionTemplate>(
        A + "/subscribe/template/activate",
        1,
        {
          id: template.id,
          revision: template.revision,
          enabled: true,
        },
      );
      const changed = await fetch(
        short(required(user).token, "flag=" + format),
        {
          headers: { "if-none-match": required(prior.etag) },
        },
      );
      assert.equal(changed.status, 200);
      assert.match(await changed.text(), /short-template\.example/);
      const shared = await equivalent(required(user).token, "flag=" + format);
      assert.match(shared.content, /short-template\.example/);
      assert.equal(
        (
          await fetch(long(required(user).token, "flag=" + format), {
            headers: { "if-none-match": required(shared.etag) },
          })
        ).status,
        304,
      );
      await h.api(A + "/subscribe/template/drop", 1, {
        id: template.id,
        revision: template.revision,
      });
      assert.ok(
        !(
          await equivalent(required(user).token, "flag=" + format)
        ).content.includes("short-template.example"),
      );
    }
    const old = user;
    await h.api(U + "/resetSecurity", 2, {});
    user = await h.one<{ token: string; uuid: string; config_version: number }>(
      "SELECT token,uuid,config_version FROM v2_user WHERE id=2",
    );
    assert.notEqual(required(user).token, required(old).token);
    assert.notEqual(required(user).uuid, required(old).uuid);
    for (const path of [
      short(required(old).token, "flag=clash"),
      long(required(old).token, "flag=clash"),
    ] as const)
      await failure(path, 403, {
        headers: { "if-none-match": required(baseline.etag) },
      });
    const rotated = await equivalent(required(user).token, "flag=clash");
    assert.ok(rotated.content.includes(required(user).uuid));
    assert.ok(!rotated.content.includes(required(old).uuid));
    assert.equal(
      (await h.api<SubscribeInfo>(U + "/getSubscribe", 2)).subscribe_url,
      "https://api.test" + short(required(user).token),
    );
    const freshGuide = await h.api<
      import("@xboard/api-client").PublishedKnowledgeArticle
    >(U + "/knowledge/fetch?id=" + guide.id, 2);
    assert.ok(freshGuide.body.includes(short(required(user).token)));
    assert.ok(!freshGuide.body.includes(required(old).token));
    console.log(
      `✓ /${prefix}: warm-cache revocation, tenant changes, SIP008 live usage, four templates and token rotation`,
    );

    // The short namespace is API-owned, but unrelated navigation still serves its SPA.
    for (const path of [
      "/",
      "/subscription",
      "/node",
      "/admin/",
      "/not-a-real-page",
      `/${prefix}-unrelated`,
    ] as const) {
      const page = await fetch(path);
      assert.equal(page.status, 200);
      assert.match(required(page.headers.get("content-type")), /text\/html/);
      const html = await page.text();
      assert.match(html, /<html/i);
      assert.ok(!html.includes(required(user).token));
      if (path === "/") {
        const asset = html.match(/<script[^>]+src="([^"]+)"/i)?.[1];
        assert.ok(asset, "Built user frontend must reference a script asset");
        const script = await fetch(
          new URL(asset, "https://api.test/").pathname,
        );
        assert.equal(script.status, 200);
        assert.match(
          required(script.headers.get("content-type")),
          /javascript/,
        );
      }
    }
    await failure("/api/not-a-real-route", 404);
    assert.equal((await fetch("/assets/not-a-real-file.js")).status, 404);
    console.log(
      `✓ /${prefix}: subscription namespace stays separate from SPA navigation and static assets`,
    );

    if (withBrowser) {
      const { chromium, expect } = await import("@playwright/test");
      const errors: string[] = [];
      server = await serveWorker({
        worker: () => h.mf,
        onError: (e) => errors.push(String(e)),
      });
      browser = await chromium.launch(browserOptions);
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === required(server).origin
          ? route.continue()
          : route.abort(),
      );
      await context.addCookies([
        {
          name: "xboard_session",
          value: required(h.tokens[1]),
          url: server.origin,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      const chosen = await openQuickSubscription(page, server.origin);
      assert.equal(chosen.pathname, short(required(user).token));
      await page
        .getByRole("button", { name: "扫描二维码订阅", exact: true })
        .click();
      await page.getByRole("button", { name: "Trojan", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Trojan", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await deliveredSubscription(page, chosen, {
        types: "trojan",
        flag: "sing_box",
        filter: "日本|premium",
        exclude: "standard",
      });
      await page.goto(server.origin + "/profile");
      await page.getByRole("button", { name: "重置", exact: true }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "确认", exact: true })
        .click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const after = await openQuickSubscription(page, server.origin);
      assert.ok(after.pathname.startsWith("/" + prefix + "/"));
      assert.notEqual(after.pathname, chosen.pathname);
      await deliveredSubscription(page, chosen, {}, 403);
      await deliveredSubscription(page, after);
      assert.deepEqual(errors, []);
      console.log(
        `✓ /${prefix}: mobile browser opens, filters and rotates short subscription links`,
      );
    }
  } finally {
    await browser?.close();
    await server?.close();
    await h.dispose();
  }
}
