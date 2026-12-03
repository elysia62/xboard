import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, expect, type Page } from "@playwright/test";
import { A, harness } from "./harness.ts";
import { browserOptions, serveWorker } from "./worker-server.ts";

const clients = {
  sing_box: "Sing-box",
  clash: "Clash",
  clashmeta: "Clash Meta",
  stash: "Stash",
  surge: "Surge",
  surfboard: "Surfboard",
};
type Format = keyof typeof clients;
type Saved = {
  format: Format;
  source: string;
  id: number | null;
  revision: number | null;
};

function editSource(format: Format, original: string, marker: string) {
  if (format === "sing_box") {
    const value = JSON.parse(original);
    value.route.rules = [
      { domain: [marker], action: "route", outbound: "direct" },
    ];
    return JSON.stringify(value, null, 2) + "\n";
  }
  if (format === "surge" || format === "surfboard")
    return (
      "# " +
      marker +
      "\n" +
      original.replace(
        "FINAL,PROXY",
        "DOMAIN," + marker + ",DIRECT\nFINAL,PROXY",
      )
    );
  return (
    "# " +
    marker +
    "\n" +
    original.replace("  - MATCH", "  - DOMAIN," + marker + ",DIRECT\n  - MATCH")
  );
}

async function typeSource(page: Page, source: string) {
  const editor = page.locator(".monaco-editor textarea.inputarea");
  await expect(editor).toBeAttached();
  await editor.focus();
  await page.keyboard.press("Control+a");
  if (source) {
    await page.evaluate((text) => navigator.clipboard.writeText(text), source);
    await page.keyboard.press("Control+v");
  } else await page.keyboard.press("Backspace");
}

export async function runTemplateBrowser(
  formats: Format[] = Object.keys(clients) as Format[],
) {
  const h = await harness(3, {}, { assets: true });
  let server: Awaited<ReturnType<typeof serveWorker>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const endpoint = A + "/subscribe/template/editor";
  const rows = async (): Promise<Saved[]> => h.api(endpoint, 1);
  const directory = fileURLToPath(
    new URL("../build/ui-alignment/", import.meta.url),
  );
  try {
    await h.grant(2);
    for (const [name, group] of [
      ["Tokyo example", 1],
      ["Private fixture", 2],
    ] as const)
      await h.api(A + "/server/manage/save", 1, {
        name,
        type: "trojan",
        host: "192.0.2.2",
        port: 443,
        server_port: 443,
        group_ids: [group],
        protocol_settings: {
          tls: { enabled: true, server_name: "node.example.test" },
        },
      });
    const account = await h.one<{ token: string }>(
      "SELECT token FROM v2_user WHERE id=2",
    );
    assert.ok(account);
    const { token } = account;
    server = await serveWorker({ worker: () => h.mf });
    const origin = server.origin;
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin,
    });
    await context.addCookies([
      {
        name: "xboard_session",
        value: h.tokens[0]!,
        url: origin,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const page = await context.newPage();
    const errors: string[] = [];
    context.on("page", (current) =>
      current.on("pageerror", (error) => errors.push(error.message)),
    );
    page.on("pageerror", (error) => errors.push(error.message));
    await mkdir(directory, { recursive: true });
    const delivered = async (format: Format, agent?: string) => {
      const url = new URL("/api/v1/client/subscribe", origin);
      url.searchParams.set("token", token);
      if (!agent) url.searchParams.set("flag", format);
      const response = await context.request.get(
        url.toString(),
        agent ? { headers: { "User-Agent": agent } } : undefined,
      );
      assert.equal(response.status(), 200, format);
      const body = await response.text();
      assert.ok(
        body.includes("Tokyo example") && !body.includes("Private fixture"),
        format,
      );
      return body;
    };
    const defaults = await rows();
    assert.deepEqual(
      defaults.map((row) => row.format),
      Object.keys(clients),
    );
    assert.ok(
      defaults.every((row) => row.id === null && row.source.length > 0),
    );
    const original = new Map<Format, string>();
    for (const format of formats) original.set(format, await delivered(format));

    const tab = (current: Page, format: Format) =>
      current.getByRole("tab", { name: clients[format], exact: true });
    const open = async (current: Page, format: Format) => {
      await current.goto(origin + "/admin/config/system/subscribe-template");
      await expect(tab(current, "sing_box")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await tab(current, format).click();
      await expect(current.locator(".monaco-editor")).toBeVisible();
    };
    const get = async (format: Format) =>
      (await rows()).find((row) => row.format === format)!;
    await open(page, "sing_box");
    for (const width of [1440, 390]) {
      await page.setViewportSize({
        width,
        height: width === 1440 ? 1000 : 844,
      });
      await page.goto(origin + "/admin/config/system");
      if (width === 1440) {
        await page
          .getByRole("navigation", { name: "系统设置分类" })
          .getByRole("button", { name: "订阅模板", exact: true })
          .click();
      } else {
        await page
          .getByRole("combobox", { name: "系统设置分类" })
          .selectOption({ label: "订阅模板" });
      }
      await expect(page).toHaveURL(
        origin + "/admin/config/system/subscribe-template",
      );
      await expect(tab(page, "sing_box")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect
        .poll(
          async () =>
            (await page.locator(".admin-template-editor").boundingBox())?.width,
        )
        .toBe(width === 1440 ? 828 : 338);
      const rect = await page.locator(".admin-template-editor").boundingBox();
      assert.ok(
        rect && rect.height === 500 && rect.x + rect.width <= width,
        JSON.stringify(rect),
      );
      const expected = width === 1440 ? { x: 564, y: 390 } : { x: 20, y: 562 };
      assert.ok(
        rect &&
          Math.abs(rect.x - expected.x) < 1 &&
          Math.abs(rect.y - expected.y) <= 2,
        JSON.stringify(rect),
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth,
      );
      assert.ok(overflow <= width, String(overflow));
      await page.screenshot({
        path: directory + "/admin-templates-" + width + ".png",
      });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    const edited = new Map<Format, string>();
    for (const format of formats) {
      const source = editSource(
        format,
        defaults.find((row) => row.format === format)!.source,
        format.replace("_", "-") + ".example.test",
      );
      edited.set(format, source);
      await tab(page, format).click();
      await typeSource(page, source);
      await expect(page.locator(".monaco-editor .view-lines")).toContainText(
        format.replace("_", "-") + ".example.test",
      );
      // Switch immediately while the debounce timer is pending.
    }
    for (const format of formats) {
      await expect
        .poll(async () => (await get(format)).source, { timeout: 12000 })
        .toBe(edited.get(format));
      const body = await delivered(format);
      assert.ok(
        body.includes(format.replace("_", "-") + ".example.test"),
        format,
      );
      if (format === "clashmeta") {
        assert.equal(await delivered(format, "mihomo/1.19.0"), body);
        assert.ok(
          !(await delivered("clash")).includes("clashmeta.example.test"),
        );
      }
    }
    for (const format of formats) {
      await open(page, format);
      const panel = page.getByRole("tabpanel");
      await expect(panel.locator(".view-lines")).toContainText(
        format === "sing_box"
          ? '"route"'
          : format.replace("_", "-") + ".example.test",
      );
    }
    const first = formats[0]!;
    await open(page, first);
    const stale = await context.newPage();
    await open(stale, first);
    const base = defaults.find((row) => row.format === first)!.source;
    const latest = editSource(first, base, "latest.example.test");
    await typeSource(page, latest);
    await expect.poll(async () => (await get(first)).source).toBe(latest);
    await typeSource(stale, editSource(first, base, "stale.example.test"));
    await expect(stale.locator(".admin-template-panel .alert")).toContainText(
      "此模板已被修改",
    );
    await stale.getByRole("button", { name: "重新载入" }).click();
    await expect(stale.locator(".admin-template-panel .alert")).toHaveCount(0);
    assert.equal((await get(first)).source, latest);
    await typeSource(stale, "invalid[{}");
    await expect(stale.locator(".admin-template-panel .alert")).toBeVisible();
    assert.equal((await get(first)).source, latest);
    assert.ok((await delivered(first)).includes("latest.example.test"));
    await stale.close();
    await page.setViewportSize({ width: 390, height: 844 });
    for (const format of formats) {
      await tab(page, format).click();
      await typeSource(page, "");
      const def = defaults.find((row) => row.format === format)!.source;
      await expect.poll(async () => (await get(format)).source).toBe(def);
      const fingerprint = (source: string) =>
        createHash("sha256").update(source).digest("hex");
      assert.equal(
        fingerprint(await delivered(format)),
        fingerprint(original.get(format)!),
        format + " untouched and restored output",
      );
      await open(page, format);
    }
    assert.deepEqual(errors, []);
    console.log(
      "✓ desktop/mobile Monaco, raw autosave, format switching, version conflicts, invalid drafts and authorized subscriptions (" +
        formats.map((format) => clients[format]).join(", ") +
        ")",
    );
  } finally {
    await browser?.close();
    await server?.close();
    await h.dispose();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await runTemplateBrowser();
