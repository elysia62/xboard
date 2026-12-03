import type { AdminNode, UserProfile, SubscribeInfo } from "@xboard/api-client";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import jsQR from "jsqr";
import { harness, A, U, now } from "./harness.ts";
import { browserOptions, serveWorker } from "./worker-server.ts";

// Real compiled Worker + D1/KV/WASM/assets. Only the optional upstream reference
// uses mock API data: it renders the unmodified pinned upstream bundle locally.
const artifacts = join(import.meta.dirname, "../build/ui-alignment");
await mkdir(artifacts, { recursive: true });
const h = await harness(
  3,
  {},
  { assets: true, site: { subscribe_path: "feed-custom" } },
);
const failures: string[] = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let server: Awaited<ReturnType<typeof serveWorker>> | undefined;
const measurements: Record<string, unknown> = {};
const notices = [
  {
    title: "服务更新",
    content: "## 服务更新\n\n请在使用文档中查看客户端配置方法。",
    sort: 0,
  },
  {
    title: "节点维护安排",
    content: "## 节点维护安排\n\n维护完成后请更新订阅。",
    sort: 1,
  },
];
const tg = "https://t.me/xboard_fixture_group";
const nodeHints = ["五分钟内节点在线情况", "使用的流量将乘以倍率进行扣除"];
const qrLabels = ["自动", "全部", "Anytls", "Vless", "Hy2"];
type Bounds = { x: number; y: number; width: number; height: number };
const qrMeasurements: Record<string, Record<string, Bounds>> = {};

async function measureQr(page: Page, upstream = false) {
  const panel = page
    .locator(upstream ? ".n-modal:visible" : "dialog[open]")
    .filter({
      has: page.getByText("选择协议:", { exact: true }),
    });
  await panel.evaluate(async (element) => {
    await Promise.allSettled(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished),
    );
  });
  const boxes = {
    dialog: (await panel.boundingBox())!,
    firstCheckbox: (await panel
      .locator(upstream ? ".n-checkbox-box" : "input[type=checkbox]")
      .first()
      .boundingBox())!,
    qr: (await panel
      .locator(upstream ? ".n-qr-code" : ".user-qr-image")
      .boundingBox())!,
    caption: (await panel
      .getByText("使用支持扫码的客户端进行订阅", { exact: true })
      .boundingBox())!,
  };
  const width = page.viewportSize()!.width;
  if (!upstream) {
    qrMeasurements[width] = boxes;
    return;
  }
  for (const [name, box] of Object.entries(boxes)) {
    for (const key of ["x", "y", "width", "height"] as const)
      assert.ok(
        Math.abs(qrMeasurements[width]![name]![key] - box[key]) < 0.25,
        `QR ${width}px ${name}.${key}: ${qrMeasurements[width]![name]![key]} / ${box[key]}`,
      );
  }
}

async function checkQrLabels(page: Page, upstream = false) {
  await expect(page.getByText("选择协议:", { exact: true })).toBeVisible();
  const labels = page.locator(
    upstream ? ".n-modal .n-checkbox__label" : ".user-qr-protocols label span",
  );
  await expect(labels).toHaveText(qrLabels);
  await expect(
    page.getByText("使用支持扫码的客户端进行订阅", { exact: true }),
  ).toBeVisible();
  const panel = page
    .locator(upstream ? ".n-modal:visible" : ".user-qr-content")
    .filter({ has: page.getByText("选择协议:", { exact: true }) });
  await expect(panel).toHaveCount(1);
  await expect(panel.getByText("复制订阅地址", { exact: true })).toHaveCount(0);
}

async function checkTelegramGuide(
  page: Page,
  expectedOrigin: string,
  upstream = false,
) {
  await page.getByRole("button", { name: "立即开始", exact: true }).click();
  for (const line of ["第一步", "第二步", "向机器人发送您的"])
    await expect(page.getByText(line, { exact: true })).toBeVisible();
  const bot = page.getByRole("link", { name: "@examplePanelBot", exact: true });
  await expect(bot).toHaveAttribute("href", "https://t.me/examplePanelBot");
  await expect(
    page.getByText("打开 Telegram 搜索", { exact: false }),
  ).toBeVisible();
  const command = page.locator(
    upstream ? ".n-modal:visible code" : ".user-binding-command",
  );
  await expect(command).toContainText(
    "/bind " + expectedOrigin + "/feed-custom/",
  );
  if (!upstream) {
    await command.click();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      await command.innerText(),
    );
    await expect(page.getByText("复制成功", { exact: true })).toBeVisible();
  }
  const width = page.viewportSize()!.width;
  await screenshot(
    page,
    (upstream ? "upstream" : "local") + "-telegram-guide-" + width,
  );
  await page.getByRole("button", { name: "我知道了", exact: true }).click();
}

async function checkNodeHints(page: Page, mobile: boolean, upstream = false) {
  for (const [i, text] of nodeHints.entries()) {
    const trigger = upstream
      ? page.locator(".n-list__header svg").nth(i)
      : page.getByRole("button", { name: text, exact: true });
    if (mobile && !upstream) await trigger.tap();
    else await trigger.hover();
    const hint = page.getByText(text, { exact: true });
    await expect(hint).toBeVisible();
    const body = upstream
      ? page.locator(".n-popover:visible")
      : page.getByRole("tooltip");
    const bubble = (await body.boundingBox())!;
    const anchor = (await trigger.boundingBox())!;
    assert.ok(
      bubble.y >= anchor.y + anchor.height,
      "Node help opens below the column",
    );
    assert.ok(
      bubble.x >= 0 && bubble.x + bubble.width <= page.viewportSize()!.width,
      "Node help fits screen",
    );
    if (mobile && !upstream)
      await page.getByText("香港 01", { exact: true }).tap();
    else await page.mouse.move(2, 2);
    await expect(hint).toBeHidden();
  }
}
const trafficFormula = "公式：(实际上行 + 实际下行) x 扣费倍率 = 扣除流量";
async function checkTrafficFormula(
  page: Page,
  mobile: boolean,
  upstream = false,
) {
  await expect(
    page.getByText("当前周期与重置记录", { exact: true }),
  ).toHaveCount(0);
  const trigger = upstream
    ? page.locator("th:last-child svg").first()
    : page.getByRole("button", { name: trafficFormula });
  if (mobile && !upstream) await trigger.tap();
  else await trigger.hover();
  const tip = page.getByText(trafficFormula, { exact: true });
  await expect(tip).toBeVisible();
  if (!upstream) {
    const rect = (await tip.boundingBox())!;
    assert.ok(rect.x >= 0 && rect.x + rect.width <= page.viewportSize()!.width);
  }
  if (mobile && !upstream)
    await page.getByText("流量明细仅保留近一个月数据以供查询。").tap();
  else await page.mouse.move(0, 0);
  await expect(tip).toBeHidden();
}

async function checkNoDocuments(page: Page, upstream = false) {
  const input = page.getByPlaceholder("使用文档");
  await input.fill("没有此文档");
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().includes("/knowledge/fetch?") &&
        new URL(response.url()).searchParams.get("keyword") === "没有此文档",
    ),
    input.press("Enter"),
  ]);
  const content = page.locator(upstream ? "body" : "main");
  await expect(content.getByText("客户端使用说明")).toHaveCount(0);
  await expect(content.getByText("搜索", { exact: true })).toBeVisible();
  await expect(content).not.toContainText(/暂无使用文档|没有匹配的文档/);
}

async function noOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  const main = page.locator(".main-content");
  if (await main.count())
    assert.ok(
      await main.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
      "Main content must not overflow horizontally",
    );
  for (const dialog of await page.getByRole("dialog").all()) {
    if (await dialog.isVisible())
      assert.ok(
        await dialog.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
        "Dialog must fit its own content",
      );
  }
}
async function screenshot(page: Page, name: string) {
  await expect(page.locator(".loading")).toHaveCount(0);
  const sidebar = page.locator(".sidebar");
  if (
    (await sidebar.count()) &&
    (await sidebar.evaluate((element) => (element as HTMLElement).inert))
  )
    await expect
      .poll(() =>
        sidebar.evaluate((element) => element.getBoundingClientRect().right),
      )
      .toBeLessThanOrEqual(0);
  await noOverflow(page);
  await page.screenshot({
    path: join(artifacts, name + ".png"),
    fullPage: true,
  });
}
async function nav(page: Page, name: string) {
  const sidebar = page.locator(".sidebar");
  if (await sidebar.evaluate((element) => (element as HTMLElement).inert))
    await page.getByRole("button", { name: "打开菜单", exact: true }).click();
  const link = sidebar.getByRole("link", {
    name,
    exact: true,
    includeHidden: true,
  });
  const group = sidebar.locator(".nav-group").filter({ has: link });
  const toggle = group.locator(":scope > .nav-group-toggle");
  if (
    (await toggle.count()) &&
    (await toggle.getAttribute("aria-expanded")) === "false"
  )
    await toggle.click();
  await link.click();
}
async function measureInnerPage(page: Page, kind: string, upstream = false) {
  return page.evaluate(
    ({ kind, upstream }) => {
      const card = (title?: string) => {
        const all = Array.from(
          document.querySelectorAll(upstream ? ".n-card" : ".panel"),
        );
        return title
          ? all.find(
              (e) =>
                e.querySelector(upstream ? ".n-card-header__main" : "h2")
                  ?.textContent === title,
            )!
          : all[0]!;
      };
      const geometry = (element: Element, parent?: Element) => {
        const r = element.getBoundingClientRect(),
          s = getComputedStyle(element),
          p = parent?.getBoundingClientRect();
        return {
          x: r.x - (p?.x ?? 0),
          y: r.y - (p?.y ?? 0),
          width: r.width,
          height: r.height,
          fontSize: s.fontSize,
          lineHeight: s.lineHeight,
          padding: s.padding,
        };
      };
      const result: Record<string, ReturnType<typeof geometry>> = {};
      if (kind === "profile") {
        for (const title of ["修改密码", "Telegram 讨论组", "重置订阅信息"]) {
          const e = card(title);
          result[title] = geometry(e);
          const heading = e.querySelector(
            upstream ? ".n-card-header__main" : "h2",
          )!;
          result[title + "标题"] = geometry(heading, e);
          // Compare visible text bounds: the upstream heading wrapper flexes
          // across the card while our semantic h2 sizes itself to its text.
          const titleRange = document.createRange();
          titleRange.selectNodeContents(heading);
          result[title + "标题"]!.width =
            titleRange.getBoundingClientRect().width;
        }
        const password = card("修改密码");
        Array.from(
          password.querySelectorAll(upstream ? ".n-input" : "input"),
        ).forEach((e, i) => {
          result["密码" + i] = geometry(e, password);
        });
        result.保存 = geometry(
          password.querySelector(
            upstream ? "button" : 'button[type="submit"]',
          )!,
          password,
        );
        const reset = card("重置订阅信息");
        result.重置提示 = geometry(
          reset.querySelector(upstream ? ".n-alert" : ".user-reset-notice")!,
          reset,
        );
        result.重置 = geometry(reset.querySelector("button")!, reset);
      } else if (kind === "knowledge") {
        result.文档分类 = geometry(card());
        result.文档条目 = geometry(
          document.querySelector(
            upstream ? ".n-list-item" : ".user-document-row",
          )!,
          card(),
        );
        result.搜索框 = geometry(
          document.querySelector(
            upstream ? ".n-input" : ".user-knowledge-search input",
          )!,
        );
        result.搜索按钮 = geometry(
          document.querySelector(
            upstream
              ? ".n-input-group button"
              : ".user-knowledge-search button",
          )!,
        );
      } else {
        result.流量面板 = geometry(card());
        result.流量提示 = geometry(
          document.querySelector(
            upstream ? ".n-alert" : ".user-traffic-notice",
          )!,
          card(),
        );
        result.表头 = geometry(document.querySelector("th")!, card());
        result.数据行 = geometry(document.querySelector("tbody tr")!, card());
      }
      return result;
    },
    { kind, upstream },
  );
}
const innerMeasurements: Record<
  string,
  Record<string, Awaited<ReturnType<typeof measureInnerPage>>>
> = { local: {}, upstream: {} };
async function decodedCanvas(page: Page, upstream = false) {
  const canvas = upstream
    ? page.locator(".n-qr-code canvas:visible")
    : page.getByRole("img", { name: "订阅二维码" });
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const raster = await page.screenshot({
    clip: {
      x: box.x - 20,
      y: box.y - 20,
      width: box.width + 40,
      height: box.height + 40,
    },
  });
  // Decode screenshot pixels, including actual CSS padding and the surrounding
  // dialog background. getImageData(canvas) alone cannot catch a missing quiet zone.
  const pixels = await page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(
      new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    );
    const copy = document.createElement("canvas");
    copy.width = bitmap.width;
    copy.height = bitmap.height;
    const ctx = copy.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return {
      data: Array.from(ctx.getImageData(0, 0, copy.width, copy.height).data),
      width: copy.width,
      height: copy.height,
    };
  }, Array.from(raster));
  return (
    jsQR(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height)
      ?.data ?? null
  );
}
try {
  await h.grant(2, { transfer_enable: 100 * 1024 ** 3 });
  await h.run("UPDATE v2_plan SET name='标准订阅' WHERE id=1");
  await h.run(
    "UPDATE v2_user SET u=?,d=? WHERE id=2",
    1024 ** 3,
    4 * 1024 ** 3,
  );
  await h.run(
    "INSERT INTO telegram_config(id,bot_enable,discuss_link) VALUES(1,1,?)",
    tg,
  );
  await h.run("UPDATE telegram_config SET bot_username='examplePanelBot'");
  for (const notice of notices)
    await h.api(A + "/notice/save", 1, { ...notice, show: true });
  await h.run(
    "INSERT INTO v2_knowledge(title,category,content) VALUES('客户端使用说明','使用文档','## 开始使用\n\n打开一键订阅，选择支持的客户端。')",
  );
  await h.api(A + "/server/manage/save", 1, {
    name: "香港 01",
    type: "vless",
    host: "hk.example.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
    tags: ["香港", "低延迟"],
    rate_bps: 10000,
    protocol_settings: { tls: { enabled: true } },
  });
  await h.api(A + "/server/manage/save", 1, {
    name: "日本 02",
    type: "hysteria2",
    host: "jp.example.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
    tags: ["日本"],
    rate_bps: 15000,
    protocol_settings: { tls: { enabled: true } },
  });
  await h.api(A + "/server/manage/save", 1, {
    name: "新加坡 03",
    type: "anytls",
    host: "sg.example.test",
    port: 443,
    server_port: 443,
    group_ids: [1],
    protocol_settings: { tls: { enabled: true } },
  });
  const nodeList = await h.api<AdminNode[]>(
    A + "/server/manage/getNodes?all=1",
    1,
  );
  const hkNode = nodeList.find(
    (node: { name: string }) => node.name === "香港 01",
  );
  const jpNode = nodeList.find(
    (node: { name: string }) => node.name === "日本 02",
  );
  assert.ok(hkNode && jpNode);
  await h.run(
    "INSERT INTO node_status(node_id,last_seen_at) VALUES(?,?),(?,?)",
    hkNode.id,
    now(),
    jpNode.id,
    now() - 1000,
  );
  await h.run(
    "INSERT INTO user_traffic_daily(user_id,node_id,day,rate_bps,raw_u,raw_d,u,d) VALUES(2,?,?,15000,1048576,4194304,1572864,6291456)",
    hkNode.id,
    Math.floor(now() / 86400) * 86400,
  );
  server = await serveWorker({
    worker: () => h.mf,
    onError: (error?: unknown) => {
      failures.push(String(error));
    },
  });
  browser = await chromium.launch(browserOptions);
  let context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === server!.origin)
      return route.continue();
    failures.push(
      "Unexpected external browser request: " +
        new URL(route.request().url()).origin,
    );
    return route.abort();
  });
  await context.addCookies([
    {
      name: "xboard_session",
      value: h.tokens[1]!,
      url: server.origin,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  let page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto(server.origin);
  await expect(page.getByText("标准订阅", { exact: true })).toBeVisible();
  const sidebar = page.locator(".sidebar");
  assert.equal(
    await sidebar
      .getByRole("link", { name: "公告", exact: true, includeHidden: true })
      .count(),
    0,
  );
  assert.equal(
    await sidebar
      .getByRole("link", { name: "我的订阅", exact: true, includeHidden: true })
      .count(),
    0,
  );
  assert.equal(await sidebar.locator('a[href="/subscription"]').count(), 0);
  assert.equal(await sidebar.locator('a[href="/notices"]').count(), 0);
  await screenshot(page, "local-dashboard-desktop");
  measurements.local = await page.evaluate(() => {
    const style = (selector: string) => {
      const e = document.querySelector(selector)!;
      const s = getComputedStyle(e),
        r = e.getBoundingClientRect();
      return {
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        fontSize: s.fontSize,
        lineHeight: s.lineHeight,
        padding: s.padding,
        color: s.color,
        border: s.border,
        borderRadius: s.borderRadius,
        fontWeight: s.fontWeight,
      };
    };
    return {
      body: style("body"),
      sidebar: style(".sidebar"),
      header: style(".topbar"),
      carousel: style(".user-announcement"),
      announcementBadge: style(
        '.user-announcement-slide[aria-hidden="false"] .user-announcement-label',
      ),
      progressTrack: style(".user-usage-progress .progress"),
      progressLabel: style(".user-usage-progress > span"),
      subscription: style(".user-dashboard-subscription"),
      cardTitle: style(".user-dashboard-subscription h2"),
      planName: style(".user-plan-name"),
      shortcut: style(".user-shortcut"),
      firstNavigationItem: style(".nav-item"),
      navigationLabel: style(".nav-item .nav-label"),
      navigationGroup: style(".nav-caption"),
      menuControl: style(".menu-toggle"),
    };
  });
  const localDetails = measurements.local as Record<
    string,
    Record<string, string | number>
  >;
  assert.equal(localDetails.announcementBadge!.height, 28);
  assert.equal(localDetails.announcementBadge!.lineHeight, "16px");
  assert.equal(localDetails.announcementBadge!.borderRadius, "2px");
  assert.equal(localDetails.progressLabel!.width, 40);
  assert.equal(localDetails.progressLabel!.padding, "0px 0px 0px 4px");
  assert.ok(
    Math.abs(
      Number(localDetails.progressTrack!.x) +
        Number(localDetails.progressTrack!.width) -
        Number(localDetails.progressLabel!.x),
    ) < 0.1,
    "Progress label reserves exactly 40px next to the rail",
  );
  const dots = page.locator(".user-announcement-dots button");
  await expect(dots.nth(0)).toHaveAttribute("aria-current", "true");
  // Check autoplay on real timers, including resumption after using the dots.
  await page.mouse.move(5, 5);
  await expect(dots.nth(1)).toHaveAttribute("aria-current", "true", {
    timeout: 7000,
  });
  await page.locator(".user-announcement").hover();
  await page.waitForTimeout(5400);
  await expect(dots.nth(1)).toHaveAttribute("aria-current", "true");
  await dots.nth(0).click();
  await page.mouse.move(5, 5);
  await expect(dots.nth(1)).toHaveAttribute("aria-current", "true", {
    timeout: 7000,
  });
  await dots.nth(0).click();
  await page
    .locator('.user-announcement-slide[aria-hidden="false"] button')
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "请在使用文档中查看客户端配置方法",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const issued = await page.evaluate(
    async () =>
      (
        (await (await fetch("/api/v1/user/getSubscribe")).json()) as {
          data: { subscribe_url: string };
        }
      ).data.subscribe_url as string,
  );
  assert.equal(new URL(issued).pathname.split("/")[1], "feed-custom");
  const quick = () =>
    page.getByRole("button", {
      name: "一键订阅 快速将节点导入对应客户端进行使用",
      exact: true,
    });
  await quick().click();
  await expect(
    page.getByRole("dialog", { name: "一键订阅", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "复制订阅地址", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "复制成功", exact: true }),
  ).toBeVisible();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    issued,
  );
  await page
    .getByRole("button", { name: "扫描二维码订阅", exact: true })
    .click();
  await expect.poll(() => decodedCanvas(page)).toBe(issued);
  await checkQrLabels(page);
  await screenshot(page, "local-qr-desktop");
  await measureQr(page);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "切换深色模式", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await quick().click();
  await page
    .getByRole("button", { name: "扫描二维码订阅", exact: true })
    .click();
  await expect.poll(() => decodedCanvas(page)).toBe(issued);
  await screenshot(page, "local-qr-dark-desktop");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "切换浅色模式", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await quick().click();
  await page
    .getByRole("button", { name: "扫描二维码订阅", exact: true })
    .click();
  await page.getByRole("checkbox", { name: "Hy2", exact: true }).click();
  const hy2 = new URL(issued);
  hy2.searchParams.set("types", "hysteria2");
  await expect.poll(() => decodedCanvas(page)).toBe(hy2.toString());
  const feed = async (url: string) => {
    const address = new URL(url);
    const response = await h.request(address.pathname + address.search, 0);
    assert.equal(response.status, 200);
    return Buffer.from(await response.text(), "base64").toString();
  };
  const allNodes = await feed(issued);
  assert.match(allNodes, /vless:\/\//);
  assert.match(allNodes, /anytls:\/\//);
  assert.doesNotMatch(await feed(hy2.toString()), /vless:\/\//);
  for (const [label, type] of [
    ["全部", "all"],
    ["自动", "auto"],
  ] as const) {
    await page.getByRole("checkbox", { name: label, exact: true }).click();
    const encoded = new URL(issued);
    encoded.searchParams.set("types", type!);
    await expect.poll(() => decodedCanvas(page)).toBe(encoded.toString());
    assert.equal(await feed(encoded.toString()), allNodes);
  }
  const invalid = new URL(issued);
  invalid.searchParams.set("types", "auto,vless");
  assert.equal(
    (await h.request(invalid.pathname + invalid.search, 0)).status,
    422,
  );
  await page.keyboard.press("Escape");
  await quick().click();
  await page
    .getByRole("button", { name: "复制HY2订阅地址", exact: true })
    .click();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    hy2.toString(),
  );
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    }),
  );
  await page.getByRole("button", { name: "复制订阅地址", exact: true }).click();
  const manual = page.getByRole("textbox", { name: "订阅地址", exact: true });
  await expect(manual).toHaveValue(issued);
  await manual.click();
  await expect(manual).toBeFocused();
  assert.equal(
    await manual.evaluate(
      (input: HTMLInputElement) =>
        (input.selectionEnd ?? 0) - (input.selectionStart ?? 0),
    ),
    issued.length,
  );
  await page.evaluate(() => Reflect.deleteProperty(navigator, "clipboard"));
  await page.keyboard.press("Escape");

  await nav(page, "节点状态");
  const table = page.getByRole("table", { name: "节点状态" });
  await expect(table).toBeVisible();
  assert.deepEqual(
    (await table.getByRole("columnheader").allTextContents()).map((v) =>
      v.trim().replace(/ ⓘ$/, ""),
    ),
    ["名称", "状态", "倍率", "标签"],
  );
  const hk = table.getByRole("row").filter({ hasText: "香港 01" });
  await expect(
    hk.getByRole("cell", { name: "在线", exact: true }),
  ).toBeVisible();
  await expect(hk).toContainText("1 x");
  const jp = table.getByRole("row").filter({ hasText: "日本 02" });
  await expect(
    jp.getByRole("cell", { name: "离线", exact: true }),
  ).toBeVisible();
  await expect(jp).toContainText("1.5 x");
  await checkNodeHints(page, false);
  await screenshot(page, "local-nodes-desktop");
  await nav(page, "个人中心");
  await expect(
    page.getByRole("heading", { name: "修改密码", exact: true }),
  ).toBeVisible();
  assert.deepEqual(
    await page.locator(".user-profile-form label").allTextContents(),
    ["旧密码", "新密码", "新密码"],
  );
  assert.equal(await page.getByRole("switch").count(), 0);
  await expect(
    page.getByRole("link", { name: "立即加入", exact: true }),
  ).toHaveAttribute("href", tg);
  assert.equal(
    await page
      .getByRole("link", { name: "立即加入", exact: true })
      .getAttribute("target"),
    null,
  );
  await expect(
    page.locator(".user-profile").getByRole("heading", { level: 2 }),
  ).toHaveText([
    "修改密码",
    "绑定 Telegram",
    "Telegram 讨论组",
    "重置订阅信息",
  ]);
  await expect(page.locator(".user-profile details")).toHaveCount(0);
  await checkTelegramGuide(page, new URL(issued).origin);
  await screenshot(page, "local-profile-desktop");
  innerMeasurements.local!["profile-1440"] = await measureInnerPage(
    page,
    "profile",
  );
  await page.getByRole("button", { name: "重置", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("确定要重置订阅信息？");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await nav(page, "使用文档");
  await expect(
    page.getByRole("button", { name: "阅读指南：客户端使用说明" }),
  ).toBeVisible();
  await expect(page.locator(".user-document-row time")).not.toContainText(
    "最后更新",
  );
  innerMeasurements.local!["knowledge-1440"] = await measureInnerPage(
    page,
    "knowledge",
  );
  await screenshot(page, "local-knowledge-list-desktop");
  const articleButton = page.getByRole("button", {
    name: "阅读指南：客户端使用说明",
    exact: true,
  });
  let releaseDetail!: () => void;
  const detailPending = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  const detailPattern = "**/knowledge/fetch?id=*";
  const detailResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname.endsWith("/knowledge/fetch") && url.searchParams.has("id")
    );
  });
  await page.route(detailPattern, async (route) => {
    await detailPending;
    await route.continue();
  });
  try {
    const requested = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname.endsWith("/knowledge/fetch") && url.searchParams.has("id")
      );
    });
    await articleButton.click();
    await requested;
    await expect(articleButton).toHaveAttribute("aria-busy", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    releaseDetail();
    await detailResponse;
    await page.unroute(detailPattern);
  }
  await expect(page.getByRole("dialog")).toContainText("开始使用");
  await screenshot(page, "local-knowledge-desktop");
  await page.keyboard.press("Escape");

  await h.run("UPDATE v2_knowledge SET show=0 WHERE title='客户端使用说明'");
  await articleButton.click();
  await expect(page.getByRole("alert")).toHaveText("文章不存在");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await h.run("UPDATE v2_knowledge SET show=1 WHERE title='客户端使用说明'");
  await articleButton.click();
  await expect(page.getByRole("dialog")).toContainText("开始使用");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await nav(page, "流量明细");
  await checkTrafficFormula(page, false);
  await screenshot(page, "local-traffic-desktop");
  assert.deepEqual(
    await page.locator(".user-traffic-table th").allTextContents(),
    ["记录时间", "实际上行", "实际下行", "扣费倍率", "总计 "],
  );
  await expect(page.locator(".user-traffic-table tbody")).toContainText(
    "1.00 MB",
  );
  await expect(page.locator(".user-traffic-table tbody")).toContainText(
    "7.50 MB",
  );
  innerMeasurements.local!["traffic-1440"] = await measureInnerPage(
    page,
    "traffic",
  );

  await context.close();
  context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === server!.origin)
      return route.continue();
    failures.push("Unexpected mobile request");
    return route.abort();
  });
  await context.addCookies([
    {
      name: "xboard_session",
      value: h.tokens[1]!,
      url: server.origin,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  page = await context.newPage();
  page.on("pageerror", (error) => failures.push(error.message));
  await page.goto(server.origin);
  await expect(page.getByText("标准订阅", { exact: true })).toBeVisible();
  for (const [name, file] of [
    ["仪表盘", "dashboard"],
    ["节点状态", "nodes"],
    ["个人中心", "profile"],
    ["使用文档", "knowledge"],
    ["流量明细", "traffic"],
  ]) {
    await nav(page, name!);
    await expect(page.locator(".sidebar")).toHaveAttribute("inert", "");
    if (file === "nodes") await checkNodeHints(page, true);
    if (file === "profile") {
      await expect(
        page.getByRole("heading", { name: "修改密码" }),
      ).toBeVisible();
      await expect(page.getByText("账户与安全", { exact: true })).toHaveCount(
        0,
      );
    }
    if (file === "traffic") await checkTrafficFormula(page, true);
    await screenshot(page, `local-${file}-mobile`);
    if (["profile", "knowledge", "traffic"].includes(file!))
      innerMeasurements.local![file + "-390"] = await measureInnerPage(
        page,
        file!,
      );
    if (file === "knowledge") await checkNoDocuments(page);
  }
  await nav(page, "仪表盘");
  await expect(page.locator(".user-announcement")).toBeVisible();
  const touchDots = page.locator(".user-announcement-dots button");
  const beforeSwipe =
    (await touchDots.nth(0).getAttribute("aria-current")) === "true" ? 0 : 1;
  const box = (await page.locator(".user-announcement").boundingBox())!;
  const touch = await context.newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width * 0.85, y: box.y + 80 }],
  });
  for (const fraction of [0.7, 0.5, 0.3, 0.1])
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: box.x + box.width * fraction, y: box.y + 80 }],
    });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await touch.detach();
  await expect(touchDots.nth(1 - beforeSwipe)).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await quick().click();
  await expect(
    page.getByRole("link", { name: "导入到 Shadowrocket", exact: true }),
  ).toBeVisible();
  const surgeLink = page.getByRole("link", {
    name: "导入到 Surge",
    exact: true,
  });
  const surge = new URL((await surgeLink.getAttribute("href"))!);
  const surgeSource = new URL(surge.searchParams.get("url")!);
  assert.equal(surgeSource.pathname, new URL(issued).pathname);
  assert.equal(surgeSource.searchParams.get("flag"), "surge");
  await screenshot(page, "local-quick-subscription-mobile");
  await page
    .getByRole("button", { name: "扫描二维码订阅", exact: true })
    .click();
  await expect.poll(() => decodedCanvas(page)).toBe(issued);
  await checkQrLabels(page);
  await screenshot(page, "local-qr-mobile");
  await measureQr(page);
  await page.keyboard.press("Escape");
  const logo = "https://branding.example.test/qr-test-logo.svg";
  await context.route(logo, (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#316c72"/><circle cx="20" cy="20" r="12" fill="#fff"/></svg>',
    }),
  );
  await h.run(
    "INSERT OR REPLACE INTO v2_settings(key,value) VALUES('logo',?)",
    JSON.stringify(logo),
  );
  await page.reload();
  await page
    .getByRole("button", { name: "一键订阅 快速将节点导入对应客户端进行使用" })
    .click();
  await page
    .getByRole("button", { name: "扫描二维码订阅", exact: true })
    .click();
  await expect(page.locator(".user-qr-image img")).toBeVisible();
  await expect.poll(() => decodedCanvas(page)).toBe(issued);
  await screenshot(page, "local-qr-logo-mobile");
  await page.keyboard.press("Escape");
  await h.run("DELETE FROM v2_settings WHERE key='logo'");
  await h.run("UPDATE v2_notice SET show=0 WHERE sort=1");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "阅读公告：服务更新" }),
  ).toBeVisible();
  await expect(page.locator(".user-announcement-dots button")).toHaveCount(0);
  await h.run("UPDATE v2_notice SET show=0");
  await page.reload();
  await expect(page.getByText("标准订阅", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "站点公告" })).toHaveCount(0);
  await screenshot(page, "local-dashboard-no-notices-mobile");
  await expect(page.getByText("Telegram 讨论组", { exact: true })).toHaveCount(
    0,
  );
  await page.goto(server.origin + "/profile");
  await checkTelegramGuide(page, new URL(issued).origin);
  await h.run("UPDATE v2_knowledge SET show=0");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1100 });
    await h.grant(3, {
      expired_at: now() - 86400,
      transfer_enable: 100 * 1024,
    });
    await h.run("UPDATE v2_user SET u=204800,d=0,telegram_id=12345 WHERE id=3");
    await context.addCookies([
      { name: "xboard_session", value: h.tokens[2]!, url: server.origin },
    ]);
    await page.goto(server.origin);
    await expect(page.getByText("已过期", { exact: true })).toBeVisible();
    await expect(page.getByText("200%", { exact: true })).toBeVisible();
    await page.goto(server.origin + "/node");
    await page.locator("main").getByRole("link", { name: "兑换续费" }).click();
    await expect(page.getByLabel("续费码", { exact: true })).toBeEnabled();
    await expect(page.getByText("暂无续费记录", { exact: true })).toBeVisible();
    await h.run("UPDATE v2_user SET expired_at=NULL WHERE id=3");
    await page.goto(server.origin);
    await expect(
      page.getByText("该订阅长期有效", { exact: true }),
    ).toBeVisible();
    await page.goto(server.origin + "/profile");
    await expect(
      page.getByRole("button", { name: "已绑定", exact: true }),
    ).toBeDisabled();
    await h.run("UPDATE v2_user SET plan_id=NULL,group_id=NULL WHERE id=3");
    await page.goto(server.origin);
    await expect(
      page.getByText("请联系管理员开通订阅。", { exact: true }),
    ).toBeVisible();
    await page.goto(server.origin + "/renewal");
    await expect(page.getByLabel("续费码", { exact: true })).toBeDisabled();
    await expect(page.locator("main")).toContainText(
      "尚未分配套餐，请联系管理员。",
    );
    await expect(page.locator("main")).not.toContainText("续费说明");
    await page.goto(server.origin + "/node");
    await expect(page.locator("main")).toHaveText(
      "没有可用节点，如果您未订阅或已过期请联系管理员。",
    );
    await page.goto(server.origin + "/knowledge");
    await expect(page.locator("main")).toHaveText("搜索");
    await page.goto(server.origin + "/traffic");
    await expect(page.getByText("无数据", { exact: true })).toBeVisible();
    await screenshot(page, "local-traffic-empty-" + width);
  }
  await context.close();

  const upstreamPath = process.env.XBOARD_UPSTREAM_BUNDLE;
  if (upstreamPath) {
    const source = await readFile(upstreamPath, "utf8");
    const background = await readFile(
      new URL(
        "../apps/user-web/src/pages/notice-background.svg",
        import.meta.url,
      ),
    );
    const iconData = process.env.XBOARD_UPSTREAM_ICONS
      ? await readFile(process.env.XBOARD_UPSTREAM_ICONS, "utf8")
      : null;
    const unavailableAssets: string[] = [];
    const upstream = await browser.newContext({
      viewport: { width: 1440, height: 1100 },
    });
    const user = await h.api<UserProfile>(U + "/info", 2);
    const subscription = await h.api<SubscribeInfo>(U + "/getSubscribe", 2);
    const upstreamNotices = notices.map((n, i) => ({
      ...n,
      id: i + 1,
      tags: [],
      img_url: "",
      created_at: now(),
    }));
    const referenceNodes = [
      {
        id: 1,
        name: "香港 01",
        is_online: 1,
        rate: 1,
        tags: ["香港", "低延迟"],
        type: "vless",
      },
      {
        id: 2,
        name: "日本 02",
        is_online: 0,
        rate: 1.5,
        tags: ["日本"],
        type: "hysteria",
        version: 2,
      },
      {
        id: 3,
        name: "新加坡 03",
        is_online: 0,
        rate: 1,
        tags: [],
        type: "anytls",
      },
    ];
    const mockedPaths: string[] = [];
    let referenceEmpty = false,
      referenceGuest = false;
    const description = "使用文档与订阅服务";
    await upstream.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== "http://upstream.test") {
        if (
          iconData &&
          [
            "https://api.iconify.design",
            "https://api.simplesvg.com",
            "https://api.unisvg.com",
          ].includes(url.origin) &&
          url.pathname === "/mdi.json"
        )
          return route.fulfill({
            contentType: "application/json",
            body: iconData,
            headers: { "access-control-allow-origin": "*" },
          });
        unavailableAssets.push(url.origin + url.pathname);
        return route.abort();
      }
      if (url.pathname === "/assets/umi.js")
        return route.fulfill({ contentType: "text/javascript", body: source });
      if (url.pathname.endsWith("background.svg"))
        return route.fulfill({
          contentType: "image/svg+xml",
          body: background,
        });
      if (url.pathname.startsWith("/api/")) {
        mockedPaths.push(url.pathname);
        let data: unknown = {};
        if (url.pathname.endsWith("/user/info"))
          data = {
            ...user,
            uuid: "00000000-0000-4000-8000-000000000002",
            balance: 0,
            commission_balance: 0,
          };
        else if (url.pathname.endsWith("/user/getSubscribe"))
          data = {
            ...subscription,
            ...user,
            plan: { name: "标准订阅" },
            subscribe_url:
              "http://upstream.test/feed-custom/disposable-reference-token",
          };
        else if (url.pathname.endsWith("/telegram/getBotInfo"))
          data = { username: "examplePanelBot" };
        else if (url.pathname.endsWith("/user/notice/fetch"))
          data = upstreamNotices;
        else if (url.pathname.endsWith("/user/getStat")) data = [0, 0, 0];
        else if (url.pathname.endsWith("/user/server/fetch"))
          data = referenceEmpty ? [] : referenceNodes;
        else if (url.pathname.endsWith("/user/knowledge/fetch"))
          data =
            referenceEmpty || url.searchParams.get("keyword")
              ? {}
              : {
                  使用文档: [
                    { id: 1, title: "客户端使用说明", updated_at: now() },
                  ],
                };
        else if (url.pathname.endsWith("/user/stat/getTrafficLog"))
          data = referenceEmpty
            ? []
            : [
                {
                  record_at: Math.floor(now() / 86400) * 86400,
                  u: 1572864,
                  d: 6291456,
                  server_rate: 1.5,
                },
              ];
        else if (url.pathname.endsWith("/comm/config"))
          data = { telegram_discuss_link: tg, is_telegram: 1 };
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({ data }),
        });
      }
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="app"></div><script>window.settings={title:"Xboard Edge",description:${JSON.stringify(description)},assets_path:"/assets",logo:"",theme:{color:"default"}};${referenceGuest ? 'localStorage.removeItem("VUE_NAIVE_ACCESS_TOKEN");' : 'localStorage.setItem("VUE_NAIVE_ACCESS_TOKEN",JSON.stringify({value:"reference-token",time:Date.now(),expire:null}));'}</script><script type="module" src="/assets/umi.js"></script></body></html>`,
      });
    });
    const reference = await upstream.newPage();
    const upstreamErrors: string[] = [];
    reference.on("pageerror", (e) => upstreamErrors.push(e.message));
    await reference.goto("http://upstream.test/#/dashboard");
    await expect(reference.getByText("标准订阅", { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await reference.waitForTimeout(500);
    await screenshot(reference, "upstream-dashboard-desktop");
    measurements.upstream = await reference.evaluate(() => {
      const carousel = document.querySelector(".n-carousel")!,
        card = Array.from(document.querySelectorAll(".n-card")).find((e) =>
          e.textContent?.includes("我的订阅"),
        )!;
      const dimensions = (e: Element) => {
        const r = e.getBoundingClientRect(),
          s = getComputedStyle(e);
        return {
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          fontSize: s.fontSize,
          lineHeight: s.lineHeight,
          padding: s.padding,
          border: s.border,
          borderRadius: s.borderRadius,
          fontWeight: s.fontWeight,
        };
      };
      return {
        body: dimensions(document.body),
        carousel: dimensions(carousel),
        announcementBadge: dimensions(
          Array.from(carousel.querySelectorAll(".n-tag")).find((element) => {
            const rect = element.getBoundingClientRect();
            const parent = carousel.getBoundingClientRect();
            return rect.x >= parent.x && rect.right <= parent.right;
          })!,
        ),
        progressTrack: dimensions(
          card.querySelector(".n-progress-graph-line-rail")!,
        ),
        progressLabel: dimensions(
          card.querySelector(".n-progress-icon--as-text")!,
        ),
        subscription: dimensions(card),
        cardTitle: dimensions(card.querySelector(".n-card-header__main")!),
        planName: dimensions(card.querySelector(".font-semibold")!),
        shortcut: dimensions(document.querySelector(".n-list-item")!),
        firstNavigationItem: dimensions(
          document.querySelector(".n-menu-item")!,
        ),
        navigationLabel: dimensions(
          document.querySelector(".n-menu-item-content-header")!,
        ),
        navigationGroup: dimensions(
          document.querySelector(".n-menu-item-group-title")!,
        ),
        menuControl: dimensions(document.querySelector("header .n-icon")!),
      };
    });
    await reference.goto("http://upstream.test/#/node");
    await expect(reference.getByText("香港 01", { exact: true })).toBeVisible();
    await reference.waitForTimeout(400);
    await checkNodeHints(reference, false, true);
    await screenshot(reference, "upstream-nodes-desktop");
    await reference.setViewportSize({ width: 390, height: 844 });
    await reference.reload();
    await expect(reference.getByText("香港 01", { exact: true })).toBeVisible();
    await reference.waitForTimeout(400);
    await checkNodeHints(reference, true, true);
    await screenshot(reference, "upstream-nodes-mobile");
    await reference.goto("http://upstream.test/#/dashboard");
    await expect(
      reference.getByText("标准订阅", { exact: true }),
    ).toBeVisible();
    await reference.waitForTimeout(400);
    await screenshot(reference, "upstream-dashboard-mobile");
    for (const width of [390, 1440]) {
      await reference.setViewportSize({
        width,
        height: width === 390 ? 844 : 1100,
      });
      await reference.getByText("一键订阅", { exact: true }).click();
      await reference.getByText("扫描二维码订阅", { exact: true }).click();
      await checkQrLabels(reference, true);
      await reference
        .getByText("使用支持扫码的客户端进行订阅", { exact: true })
        .evaluate(async (caption) => {
          const overlay = caption.closest(".n-modal-container");
          if (overlay)
            await Promise.allSettled(
              overlay
                .getAnimations({ subtree: true })
                .map((animation) => animation.finished),
            );
        });
      await screenshot(reference, `upstream-qr-${width}`);
      await measureQr(reference, true);
      const referenceUrl = new URL(
        "http://upstream.test/feed-custom/disposable-reference-token",
      );
      await expect
        .poll(() => decodedCanvas(reference, true))
        .toBe(referenceUrl.toString());
      for (const [choice, types] of [
        ["全部", "all"],
        ["自动", "auto"],
        ["Hy2", "hysteria2"],
      ] as const) {
        await reference.getByText(choice, { exact: true }).click();
        referenceUrl.searchParams.set("types", types);
        await expect
          .poll(() => decodedCanvas(reference, true))
          .toBe(referenceUrl.toString());
      }
      await reference.reload();
      await expect(
        reference.getByText("标准订阅", { exact: true }),
      ).toBeVisible();
    }
    for (const name of [
      "carousel",
      "announcementBadge",
      "progressTrack",
      "progressLabel",
      "subscription",
      "cardTitle",
      "planName",
      "shortcut",
      "firstNavigationItem",
      "navigationLabel",
      "navigationGroup",
      "menuControl",
    ]) {
      const local = (
        measurements.local as Record<string, Record<string, string | number>>
      )[name]!;
      const original = (
        measurements.upstream as Record<string, Record<string, string | number>>
      )[name]!;
      for (const key of ["x", "y", "height"])
        assert.ok(
          Math.abs(Number(local[key]) - Number(original[key])) < 0.1,
          `${name}.${key} must match rendered upstream dimensions: ${local[key]} / ${original[key]}`,
        );
      if (name !== "menuControl")
        assert.equal(local.fontSize, original.fontSize, `${name} font size`);
      if (
        ["announcementBadge", "progressTrack", "progressLabel"].includes(name)
      ) {
        assert.ok(
          Math.abs(Number(local.width) - Number(original.width)) < 0.1,
          `${name} width matches rendered upstream`,
        );
        assert.equal(
          local.padding,
          original.padding,
          `${name} padding matches rendered upstream`,
        );
      }
    }
    for (const width of [1440, 390]) {
      await reference.setViewportSize({
        width,
        height: width === 390 ? 844 : 1100,
      });
      for (const kind of ["profile", "knowledge", "traffic"]) {
        await reference.goto("http://upstream.test/#/" + kind);
        await expect(reference.locator(".n-card").first()).toBeVisible();
        await reference.waitForTimeout(1100);
        innerMeasurements.upstream![kind + "-" + width] =
          await measureInnerPage(reference, kind, true);
        await screenshot(reference, `upstream-${kind}-${width}`);
        if (kind === "traffic")
          await checkTrafficFormula(reference, width === 390, true);
        if (kind === "knowledge") await checkNoDocuments(reference, true);
      }
    }
    await writeFile(
      join(artifacts, "inner-page-measurements.json"),
      JSON.stringify(innerMeasurements, null, 2) + "\n",
    );
    for (const [pageName, groups] of Object.entries(innerMeasurements.local!)) {
      for (const [name, local] of Object.entries(groups)) {
        const original = innerMeasurements.upstream![pageName]![name]!;
        for (const key of ["x", "y", "width", "height"] as const) {
          // Wallet/notification cards are deliberately absent; compare password,
          // Telegram and reset card internals relative to their own card.
          if (
            pageName.startsWith("profile") &&
            key === "y" &&
            ["修改密码", "Telegram 讨论组", "重置订阅信息"].includes(name)
          )
            continue;
          // Automatic table column widths depend on browser rounding and sort controls.
          if (name === "表头" && key === "width") continue;
          assert.ok(
            Math.abs(local[key] - original[key]) < 0.2,
            `${pageName} ${name}.${key}: ${local[key]} / ${original[key]}`,
          );
        }
        assert.equal(
          local.fontSize,
          original.fontSize,
          `${pageName} ${name} font size`,
        );
      }
    }
    for (const width of [1440, 390]) {
      await reference.setViewportSize({
        width,
        height: width === 390 ? 844 : 1100,
      });
      await reference.goto("http://upstream.test/#/profile");
      await checkTelegramGuide(reference, "http://upstream.test", true);
    }
    referenceEmpty = true;
    for (const width of [1440, 390]) {
      await reference.setViewportSize({
        width,
        height: width === 390 ? 844 : 1100,
      });
      await reference.goto("http://upstream.test/#/traffic");
      await expect(
        reference.getByText("无数据", { exact: true }),
      ).toBeVisible();
      await screenshot(reference, "upstream-traffic-empty-" + width);
      await reference.goto("http://upstream.test/#/node");
      await expect(reference.getByRole("alert")).toContainText(
        "没有可用节点，如果您未订阅或已过期请",
      );
    }
    referenceGuest = true;
    for (const width of [1440, 390]) {
      await reference.setViewportSize({
        width,
        height: width === 390 ? 844 : 1100,
      });
      await reference.goto("http://upstream.test/#/login");
      await reference.reload();
      await expect(reference).toHaveTitle("登录页 | Xboard Edge");
      await expect(
        reference.getByText(description, { exact: true }),
      ).toBeVisible();
      await reference
        .getByRole("button", { name: "登入", exact: true })
        .click();
      await expect(
        reference.getByText("请输入用户名和密码", { exact: true }),
      ).toBeVisible();
    }
    measurements.reference = {
      sha256: createHash("sha256").update(source).digest("hex"),
      mockedPaths: [...new Set(mockedPaths)],
      errors: upstreamErrors,
      unavailableAssets: [...new Set(unavailableAssets)],
      note: "Unmodified pinned upstream bundle; local fixture API only. Commercial navigation intentionally remains in reference screenshots.",
    };
    assert.deepEqual(upstreamErrors, []);
    await upstream.close();
  }
  await writeFile(
    join(artifacts, "measurements.json"),
    JSON.stringify(measurements, null, 2) + "\n",
  );
  assert.deepEqual(failures, []);
  console.log(
    "✓ Real Chromium: carousel autoplay/hover/dots/read/touch swipe, light/dark QR screenshot pixel decoding/copy/custom prefix, four node columns/live state, profile/Telegram, desktop + 390px, no horizontal overflow",
  );
  if (upstreamPath)
    console.log(
      "✓ Unmodified upstream theme rendered with controlled API data; desktop/mobile dashboard and node reference screenshots saved",
    );
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
