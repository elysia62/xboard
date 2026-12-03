import type { Route } from "@playwright/test";
import { required } from "./test-types.ts";
import type { AdminNotice } from "@xboard/api-client";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { A, U, harness } from "./harness.ts";
import { serveWorker, browserOptions } from "./worker-server.ts";

const withBrowser = process.argv.includes("--browser");
const h = await harness(3, {}, { assets: withBrowser });
const base = A + "/notice";
const all = async () =>
  (
    await h.api<{ items: Omit<AdminNotice, "content">[]; total: number }>(
      base + "/fetch",
      1,
    )
  ).items;
const publicList = () => h.api<AdminNotice[]>(U + "/notice/fetch", 2);
const popups = (uid = 2) =>
  h.api<AdminNotice[]>(U + "/notice/fetch?popup=1&viewer_id=" + uid, uid);
const get = (id: number) => h.api<AdminNotice>(base + "/fetch?id=" + id, 1);
const create = (title: string, sort: number, show = true) =>
  h.api<AdminNotice>(base + "/save", 1, {
    title,
    content: "Plain text " + title,
    sort,
    show,
  });
const save = (
  notice: AdminNotice,
  patch: Record<string, unknown> = {},
  expected = 200,
) =>
  h.api(
    base + "/save",
    1,
    {
      id: notice.id,
      revision: notice.revision,
      title: notice.title,
      content: notice.content,
      show: !!notice.show,
      sort: notice.sort,
      ...patch,
    },
    expected,
  );
const auditCount = async () =>
  required(
    await h.one<{ n: number }>(
      "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'notice.%'",
    ),
  ).n;
let browser: import("@playwright/test").Browser | undefined,
  server: Awaited<ReturnType<typeof serveWorker>> | undefined;
try {
  await h.run(
    "INSERT INTO v2_notice(id,title,content,show) VALUES(1,'Default notice','Fresh body',0)",
  );
  const legacy = await get(1);
  assert.equal(legacy.revision, 1);
  assert.equal(legacy.sort, 0);
  assert.equal(legacy.updated_at, legacy.created_at);
  assert.equal(legacy.img_url, "");
  assert.deepEqual(legacy.tags, []);
  assert.equal(legacy.popup, false);
  const first = await create("First notice", 50),
    second = await create("Second notice", 20),
    hidden = await create("Hidden notice", 0, false);
  assert.deepEqual(
    (await publicList()).map((v) => v.id),
    [second.id, first.id],
  );
  assert.deepEqual(
    (await all()).map((v) => v.id),
    [hidden.id, legacy.id, second.id, first.id],
  );
  for (const [route, value] of [
    ["save", { title: "Unauthorized", content: "No", sort: 0 }],
    ["show", { ...first, show: false }],
    ["drop", first],
    ["sort", { ids: [first.id], revisions: [first.revision] }],
  ] as const)
    await h.api(base + "/" + route, 2, value, 403);
  for (const invalid of [
    { sort: -1 },
    { sort: 100001 },
    { sort: 0.5 },
    { sort: "10" },
    { title: "  " },
  ] as const)
    await h.api(
      base + "/save",
      1,
      { title: "Bad", content: "No", ...invalid },
      422,
    );
  await h.api(
    base + "/save",
    1,
    { id: first.id, title: "Missing revision", content: "No" },
    422,
  );
  await h.api(
    base + "/save",
    1,
    { id: 99999, revision: 1, title: "Unknown", content: "No" },
    404,
  );
  assert.equal(
    await h.one<{ id: number }>("SELECT id FROM v2_notice WHERE id=99999"),
    null,
  );
  const snapshot = await get(first.id),
    beforeRace = await auditCount();
  const results = await Promise.all([
    h.request(base + "/save", 1, {
      ...snapshot,
      title: "Race winner A",
      show: true,
      created_at: undefined,
      updated_at: undefined,
    }),
    h.request(base + "/save", 1, {
      ...snapshot,
      title: "Race winner B",
      show: true,
      created_at: undefined,
      updated_at: undefined,
    }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  for (const result of results) await result.text();
  assert.equal((await get(first.id)).revision, snapshot.revision + 1);
  assert.equal(await auditCount(), beforeRace + 1);
  await save(snapshot, {}, 409);
  console.log(
    "✓ fresh notice defaults are complete; ordered public lists exclude hidden content, authorization/validation precede writes, stale/unknown edits cannot overwrite or recreate records",
  );

  let current = await get(second.id);
  await h.api(base + "/show", 1, {
    id: current.id,
    revision: current.revision,
    show: false,
  });
  assert.ok(!(await publicList()).some((v) => v.id === second.id));
  await h.api(
    base + "/show",
    1,
    { id: current.id, revision: current.revision, show: true },
    409,
  );
  current = await get(second.id);
  await h.api(base + "/show", 1, {
    id: current.id,
    revision: current.revision,
    show: true,
  });
  const ordered = [
    await get(first.id),
    await get(second.id),
    await get(hidden.id),
    await get(legacy.id),
  ];
  const initialSortKeys = (await all()).map((v) => v.sort);
  await h.api(base + "/sort", 1, {
    ids: ordered.map((v) => v.id),
    revisions: ordered.map((v) => v.revision),
  });
  assert.deepEqual(
    (await all()).map((v) => v.id),
    ordered.map((v) => v.id),
  );
  assert.deepEqual(
    (await all()).map((v) => v.sort),
    initialSortKeys,
  );
  assert.deepEqual(
    (await publicList()).map((v) => v.id),
    [first.id, second.id],
  );
  const beforeBadSort = await all(),
    beforeSortAudit = await auditCount();
  await h.api(
    base + "/sort",
    1,
    {
      ids: beforeBadSort.map((v) => v.id).reverse(),
      revisions: beforeBadSort.map((v, i) => v.revision - +(i === 0)).reverse(),
    },
    409,
  );
  await h.api(
    base + "/sort",
    1,
    {
      ids: [first.id, 99999],
      revisions: [required(beforeBadSort[0]).revision, 1],
    },
    409,
  );
  await h.api(
    base + "/sort",
    1,
    { ids: [first.id, first.id], revisions: [1, 1] },
    422,
  );
  await h.api(base + "/sort", 1, { ids: [first.id], revisions: [] }, 422);
  await h.api(
    base + "/sort",
    1,
    {
      ids: Array.from({ length: 101 }, (_, i) => i + 1),
      revisions: Array(101).fill(1),
    },
    422,
  );
  assert.deepEqual(await all(), beforeBadSort);
  assert.equal(await auditCount(), beforeSortAudit);
  console.log(
    "✓ explicit show/hide and bounded atomic sorting preserve whole-list revisions and audit only winning changes",
  );

  const doomed = await create("Deleted final notice", 99);
  await h.api(base + "/drop", 1, doomed);
  assert.equal(
    required(
      required(
        await h.one<{ deleted_at: number | null }>(
          "SELECT deleted_at FROM v2_notice WHERE id=?",
          doomed.id,
        ),
      ).deleted_at,
    ) > 0,
    true,
  );
  await h.api<AdminNotice>(base + "/fetch?id=" + doomed.id, 1, undefined, 404);
  await h.api(base + "/drop", 1, doomed, 404);
  await h.api(base + "/show", 1, { ...doomed, show: true }, 404);
  await h.api(
    base + "/save",
    1,
    { ...doomed, title: "Cannot return", content: "No", sort: 0 },
    404,
  );
  const next = await create("New identity", 99);
  assert.ok(next.id > doomed.id);
  assert.ok(!(await all()).some((v) => v.id === doomed.id));
  assert.ok(!(await publicList()).some((v) => v.id === doomed.id));
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ deletion retains identity tombstones, cannot be undone by stale editors, and does not generate mail",
  );

  const imageUrl = "https://notice-images.example.test/notice.png";
  const metadata = await h.api<AdminNotice>(base + "/save", 1, {
    title: "Media metadata",
    content: "Rich fields, plain text",
    sort: 0,
    show: false,
    img_url: imageUrl,
    tags: [" Update ", "Update", "<b>plain tag</b>"],
    popup: true,
  });
  let media = await get(metadata.id);
  assert.equal(media.img_url, imageUrl);
  assert.deepEqual(media.tags, ["Update", "<b>plain tag</b>"]);
  assert.equal(media.popup, true);
  assert.ok(!(await popups()).some((notice) => notice.id === media.id));
  const badImages = [
    "http://example.test/a.png",
    "javascript:alert(1)",
    "data:image/svg+xml,<svg/>",
    "//example.test/a.png",
    "https://user:password@example.test/a.png",
    "https://example.test/\nimage.png",
    "https://example.test/%0aimage.png",
    " https://example.test/a.png",
    "https:\\example.test/a.png",
  ];
  for (const img_url of badImages)
    await h.api(
      base + "/save",
      1,
      { title: "Invalid media", content: "No", img_url },
      422,
    );
  for (const invalid of [
    { tags: Array(11).fill("tag") },
    { tags: ["x".repeat(33)] },
    { tags: ["bad\nlabel"] },
    { tags: [" "] },
    { popup: 1 },
    { popup: "true" },
  ] as const)
    await h.api(
      base + "/save",
      1,
      { title: "Invalid metadata", content: "No", ...invalid },
      422,
    );
  await h.api<AdminNotice[]>(U + "/notice/fetch?popup=true", 2, undefined, 422);
  await h.api<AdminNotice[]>(U + "/notice/fetch?popup=1", 0, undefined, 401);
  await h.api<AdminNotice[]>(
    U + "/notice/fetch?popup=1&viewer_id=3",
    2,
    undefined,
    409,
  );
  await save(media, { title: "Old editor preserves media" });
  media = await get(media.id);
  assert.equal(media.img_url, imageUrl);
  assert.equal(media.popup, true);
  assert.deepEqual(media.tags, ["Update", "<b>plain tag</b>"]);
  await save(media, { show: true });
  media = await get(media.id);
  assert.equal(
    required((await popups()).find((notice) => notice.id === media.id))
      .revision,
    media.revision,
  );
  await h.api<AdminNotice>(base + "/save", 1, {
    id: media.id,
    revision: media.revision,
    title: media.title,
    content: media.content,
    show: false,
    sort: 0,
    img_url: null,
    tags: null,
    popup: false,
  });
  media = await get(media.id);
  assert.equal(media.img_url, "");
  assert.deepEqual(media.tags, []);
  assert.equal(media.popup, false);
  await h.db.batch(
    Array.from({ length: 51 }, (_, i) =>
      h.db
        .prepare(
          "INSERT INTO v2_notice(title,content,show,popup,sort,updated_at) VALUES(?,'bounded',1,1,100000,unixepoch())",
        )
        .bind("Popup cap " + i),
    ),
  );
  assert.equal((await popups()).length, 50);
  const liveRows = (
    await h.db
      .prepare(
        "SELECT id FROM v2_notice WHERE show=1 AND deleted_at IS NULL ORDER BY sort,COALESCE(sort_tie,id) DESC,id DESC",
      )
      .all()
  ).results;
  for (const current of [1, 2, Math.ceil(liveRows.length / 5), 200] as const) {
    const response = await h.request(
      U + "/notice/fetch" + (current === 1 ? "" : "?current=" + current),
      2,
    );
    assert.equal(response.status, 200);
    const { data, total } = (await response.json()) as {
      data: AdminNotice[];
      total: number;
    };
    assert.equal(total, liveRows.length);
    assert.deepEqual(
      data.map((row) => row.id),
      liveRows.slice((current - 1) * 5, current * 5).map((row) => row.id),
    );
  }
  const firstFilteredPage = await h.api<{
    items: Omit<AdminNotice, "content">[];
    total: number;
    page: number;
    per_page: number;
  }>(base + "/fetch?page_size=10&search=Popup%20cap", 1);
  const lastFilteredPage = await h.api<{
    items: Omit<AdminNotice, "content">[];
    total: number;
    page: number;
    per_page: number;
  }>(base + "/fetch?page=6&page_size=10&search=Popup%20cap", 1);
  assert.equal(firstFilteredPage.total, 51);
  assert.equal(firstFilteredPage.items.length, 10);
  assert.ok(firstFilteredPage.items.every((row) => !("content" in row)));
  assert.equal(lastFilteredPage.items.length, 1);
  assert.ok(
    !firstFilteredPage.items.some(
      (row) => row.id === required(lastFilteredPage.items[0]).id,
    ),
  );
  const secondPage = (
    await h.api<{
      items: Omit<AdminNotice, "content">[];
      total: number;
      page: number;
      per_page: number;
    }>(base + "/fetch?page=2", 1)
  ).items;
  const crossPage = secondPage.find((notice) =>
    notice.title.startsWith("Popup cap "),
  );
  assert.ok(crossPage);
  assert.deepEqual(
    (
      await h.api<{
        items: Omit<AdminNotice, "content">[];
        total: number;
        page: number;
        per_page: number;
      }>(
        base +
          "/fetch?search=" +
          encodeURIComponent(crossPage.title.toLowerCase()),
        1,
      )
    ).items
      .filter((row) => row.title === crossPage.title)
      .map((row) => row.id),
    [crossPage.id],
  );
  assert.deepEqual(
    (
      await h.api<{
        items: Omit<AdminNotice, "content">[];
        total: number;
        page: number;
        per_page: number;
      }>(base + "/fetch?search=%25", 1)
    ).items,
    [],
  );
  const sortWindow = await h.api<Pick<AdminNotice, "id" | "revision">[]>(
    base + "/sort?page=1",
    1,
  );
  assert.equal(sortWindow.length, 51);
  assert.equal(required(secondPage[0]).id, required(sortWindow[50]).id);
  const neighbors = [sortWindow[50], sortWindow[49]];
  const move = {
    ids: neighbors.map((row) => required(row).id),
    revisions: neighbors.map((row) => required(row).revision),
  };
  await h.api(base + "/sort", 1, move);
  assert.deepEqual(
    (
      await h.api<Pick<AdminNotice, "id" | "revision">[]>(
        base + "/sort?page=1",
        1,
      )
    )
      .slice(49)
      .map((row) => row.id),
    move.ids,
  );
  assert.deepEqual(
    required(
      (
        await h.api<Pick<AdminNotice, "id" | "revision">[]>(
          base + "/sort?page=2",
          1,
        )
      )[0],
    ).id,
    required(sortWindow[49]).id,
  );
  assert.deepEqual(
    (
      await h.api<Pick<AdminNotice, "id" | "revision">[]>(
        base + "/sort?page=1",
        1,
      )
    ).slice(0, 49),
    sortWindow.slice(0, 49),
  );
  await h.api(base + "/sort", 1, move, 409);
  await h.run(
    "UPDATE v2_notice SET deleted_at=unixepoch(),show=0 WHERE title LIKE 'Popup cap %'",
  );
  assert.deepEqual(await popups(), []);
  console.log(
    "✓ HTTPS images, bounded deduplicated tags and boolean popups validate strictly; optional legacy edits preserve metadata, popup queries isolate identity and cap results",
  );

  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const failures: string[] = [];
    server = await serveWorker({
      worker: () => h.mf,

      onError: (e) => failures.push(String(e)),
    });
    browser = await chromium.launch(browserOptions);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === "https://notice-images.example.test") {
        assert.equal(route.request().headers().referer, undefined);
        return route.fulfill(
          url.pathname === "/notice.png"
            ? {
                contentType: "image/svg+xml",
                body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="green"/></svg>',
              }
            : { status: 404, body: "missing" },
        );
      }
      if (new URL(route.request().url()).origin === required(server).origin)
        return route.continue();
      failures.push("Unexpected external request");
      return route.abort();
    });
    const authenticate = (uid: number) =>
      context.addCookies([
        {
          name: "xboard_session",
          value: required(h.tokens[uid - 1]),
          url: required(server).origin,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
    await authenticate(1);
    const page = await context.newPage();
    await page.clock.install();
    page.on("pageerror", (e) => failures.push(e.message));
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const row = () =>
      page.getByRole("row").filter({ hasText: "Browser notice" });
    await page.goto(server.origin + "/admin/notices");
    await button("添加公告").click();
    await page.getByLabel("标题", { exact: true }).fill("Browser notice");
    await page
      .getByLabel("公告内容", { exact: true })
      .fill(
        "<script>(window as Window & { noticeInjected?: boolean }).noticeInjected=true</script>\nLine two",
      );
    await page.getByLabel("公告背景", { exact: true }).fill(imageUrl);
    await page
      .getByLabel("节点标签", { exact: true })
      .fill("Update, Update, <b>plain tag</b>");
    await button("提交").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    assert.deepEqual(
      required(
        (await all()).find((notice) => notice.title === "Browser notice"),
      ).tags,
      ["Update", "<b>plain tag</b>"],
    );
    await page
      .getByRole("textbox", { name: "搜索公告标题" })
      .fill("BROWSER NOTICE");
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await button("重置").click();
    await button("编辑排序").click();
    await button("下移 Browser notice").click();
    await button("保存排序").click();
    await expect(row()).toBeVisible();
    await button("编辑排序").click();
    await button("上移 Browser notice").click();
    await button("保存排序").click();
    await expect(row()).toBeVisible();
    await row()
      .getByRole("switch", { name: "显示 Browser notice", exact: true })
      .click();
    await expect(row().getByRole("switch")).not.toBeChecked();
    assert.ok(!(await publicList()).some((v) => v.title === "Browser notice"));
    await row()
      .getByRole("switch", { name: "显示 Browser notice", exact: true })
      .click();
    await expect(row().getByRole("switch")).toBeChecked();
    assert.equal(required((await publicList())[0]).title, "Browser notice");
    await row().getByRole("button", { name: "编辑", exact: true }).click();
    const editing = await get(
      required((await all()).find((v) => v.title === "Browser notice")).id,
    );
    await save(editing, { content: "Another administrator changed this" });
    await page
      .getByLabel("公告内容", { exact: true })
      .fill("Stale draft must remain");
    await button("提交").click();
    await expect(page.getByRole("alert")).toContainText("公告已被修改");
    await expect(page.getByLabel("公告内容", { exact: true })).toHaveValue(
      "Stale draft must remain",
    );
    await button("取消").click();
    await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === base + "/fetch" &&
          response.status() === 200,
      ),
      page
        .getByRole("textbox", { name: "搜索公告标题" })
        .fill("Browser notice"),
    ]);
    await expect(row()).toBeVisible();
    await row().getByRole("button", { name: "编辑", exact: true }).click();
    await expect(page.getByLabel("公告内容", { exact: true })).toHaveValue(
      "Another administrator changed this",
    );
    await expect(page.getByLabel("公告背景", { exact: true })).toHaveValue(
      imageUrl,
    );
    await page
      .getByLabel("公告内容", { exact: true })
      .fill(
        "<script>(window as Window & { noticeInjected?: boolean }).noticeInjected=true</script>\nLine two",
      );
    await mkdir("build/notices-browser", { recursive: true });
    await page.screenshot({
      path: "build/notices-browser/editor-mobile.png",
      animations: "disabled",
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await button("提交").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await authenticate(2);
    await page.goto(server.origin + "/");
    const noticeCard = page.getByRole("button", {
      name: "阅读公告：Browser notice",
      exact: true,
    });
    const cover = noticeCard.locator("img");
    await expect(cover).toHaveAttribute("referrerpolicy", "no-referrer");
    await expect(cover).toHaveJSProperty("naturalWidth", 1);
    await noticeCard.click();
    const detail = page.getByRole("dialog", { name: "Browser notice" });
    await expect(detail.getByRole("img")).toHaveCount(0);
    await expect(
      detail.getByText("<b>plain tag</b>", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("dialog")).toContainText("Line two");
    await expect(page.getByRole("dialog").locator("script")).toHaveCount(0);
    assert.equal(
      await page.evaluate(
        () => (window as Window & { noticeInjected?: boolean }).noticeInjected,
      ),
      undefined,
    );
    await authenticate(1);
    await page.goto(server.origin + "/admin/notices");
    await row().getByRole("button", { name: "删除", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Browser notice");
    await button("取消").click();
    assert.ok((await all()).some((v) => v.title === "Browser notice"));
    await row().getByRole("button", { name: "删除", exact: true }).click();
    await button("确认删除").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row()).toHaveCount(0);
    assert.ok(!(await publicList()).some((v) => v.title === "Browser notice"));
    console.log(
      "✓ 390px admin create/sort/show/hide/delete and stale-edit recovery work against the unified Worker; user plain-text rendering stays safe and ordered",
    );

    await button("添加公告").click();
    await page.getByLabel("标题", { exact: true }).fill("Popup notice");
    await page
      .getByLabel("公告内容", { exact: true })
      .fill(
        "Popup body <script>(window as Window & { noticeInjected?: boolean }).noticeInjected=true</script>",
      );
    await page
      .getByLabel("公告背景", { exact: true })
      .fill("https://notice-images.example.test/missing.png");
    await page
      .getByLabel("节点标签", { exact: true })
      .fill("Popup, <img src=x onerror=alert(1)>");
    await page.getByLabel("登录后弹窗提醒", { exact: true }).check();
    await button("提交").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const popupId = required(
      (await all()).find((notice) => notice.title === "Popup notice"),
    ).id;
    assert.equal((await get(popupId)).popup, true);
    const isPopup = (url: string) => {
      const parsed = new URL(url);
      return (
        parsed.pathname === U + "/notice/fetch" &&
        parsed.searchParams.get("popup") === "1"
      );
    };
    const popupRequests = [];
    page.on("request", (request) => {
      if (isPopup(request.url())) popupRequests.push(request.url());
    });
    const nextPopup = () =>
      page.waitForResponse((response) => isPopup(response.url()));
    const openUser = async (uid: number) => {
      await authenticate(uid);
      await Promise.all([
        nextPopup(),
        page.goto(required(server).origin + "/profile"),
      ]);
    };
    const focusRefresh = async () => {
      await page.clock.runFor(5001);
      await Promise.all([
        nextPopup(),
        page.evaluate(() => window.dispatchEvent(new Event("focus"))),
      ]);
    };
    const popupDialog = () =>
      page.getByRole("dialog", { name: "Popup notice", exact: true });
    const storageKey = (uid: number) => "xboard:notice-dismissed:v1:" + uid;
    const readStorage = (uid: number) =>
      page.evaluate(
        (key) =>
          JSON.parse(localStorage.getItem(key) ?? "[]") as {
            id: number;
            revision: number;
          }[],
        storageKey(uid),
      );
    await context.clearCookies();
    await page.goto(server.origin + "/");
    await expect(button("登入")).toBeVisible();
    await page.clock.runFor(60000);
    assert.equal(
      popupRequests.length,
      0,
      "The sign-in screen must not request user announcements",
    );
    await openUser(2);
    await expect(popupDialog()).toBeVisible();
    await expect(popupDialog()).toContainText("图片暂时无法显示");
    await expect(popupDialog()).toContainText("<img src=x onerror=alert(1)>");
    await expect(popupDialog()).toContainText("Popup body");
    await expect(popupDialog().locator("script")).toHaveCount(0);
    assert.equal(
      await page.evaluate(
        () => (window as Window & { noticeInjected?: boolean }).noticeInjected,
      ),
      undefined,
    );
    await page.screenshot({
      path: "build/notices-browser/popup-mobile.png",
      animations: "disabled",
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    const revision1 = (await get(popupId)).revision;
    await button("知道了").click();
    await expect(popupDialog()).toHaveCount(0);
    assert.deepEqual(await readStorage(2), [
      { id: popupId, revision: revision1 },
    ]);
    await Promise.all([nextPopup(), page.reload()]);
    await expect(popupDialog()).toHaveCount(0);
    await page.clock.runFor(5001);
    const idleRequests = popupRequests.length;
    await page.clock.runFor(60000);
    assert.equal(
      popupRequests.length,
      idleRequests,
      "Acknowledged popups must stop periodic polling",
    );
    await openUser(3);
    await expect(popupDialog()).toBeVisible();
    assert.deepEqual(await readStorage(3), []);
    await button("知道了").click();
    assert.deepEqual(await readStorage(3), [
      { id: popupId, revision: revision1 },
    ]);
    await save(await get(popupId), {
      content: "Popup revision two",
      img_url: imageUrl,
    });
    await openUser(2);
    await expect(popupDialog()).toContainText("Popup revision two");
    await expect(popupDialog().getByRole("img")).toHaveJSProperty(
      "naturalWidth",
      1,
    );
    const revision2 = (await get(popupId)).revision;
    await page.evaluate(
      ({ key }) =>
        localStorage.setItem(
          key,
          JSON.stringify(
            Array.from({ length: 100 }, (_, i) => ({
              id: 10000 + i,
              revision: 1,
            })),
          ),
        ),
      { key: storageKey(2) },
    );
    await button("知道了").click();
    const stored = await readStorage(2);
    assert.equal(stored.length, 100);
    assert.deepEqual(stored.at(-1), { id: popupId, revision: revision2 });
    assert.ok(
      stored.every((item) => Object.keys(item).sort().join() === "id,revision"),
    );
    assert.deepEqual(await readStorage(3), [
      { id: popupId, revision: revision1 },
    ]);
    console.log(
      "✓ published popups render safe image/tag content; login is quiet, dismissal survives reload, revisions and user accounts remain isolated, storage is bounded and idle polling stops",
    );

    await save(await get(popupId), { content: "Withdraw this popup" });
    await focusRefresh();
    await expect(popupDialog()).toContainText("Withdraw this popup");
    let notice = await get(popupId);
    await h.api(base + "/show", 1, {
      id: popupId,
      revision: notice.revision,
      show: false,
    });
    assert.deepEqual(await popups(), []);
    await Promise.all([nextPopup(), page.clock.runFor(30001)]);
    await expect(popupDialog()).toHaveCount(0);
    const hiddenRequests = popupRequests.length;
    await page.clock.runFor(60000);
    assert.equal(popupRequests.length, hiddenRequests);
    notice = await get(popupId);
    await h.api(base + "/show", 1, {
      id: popupId,
      revision: notice.revision,
      show: true,
    });
    await focusRefresh();
    await expect(popupDialog()).toBeVisible();
    const failedRevision = (await get(popupId)).revision;
    const failedRoute = async (route: Route) => {
      if (!isPopup(route.request().url())) return route.fallback();
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { message: "Temporary fixture failure" },
        }),
      });
    };
    await page.route("**/api/v1/user/notice/fetch?*", failedRoute);
    await Promise.all([nextPopup(), page.clock.runFor(30001)]);
    await expect(popupDialog()).toHaveCount(0);
    assert.ok(
      !(await readStorage(2)).some(
        (item) => item.id === popupId && item.revision === failedRevision,
      ),
    );
    await page.unroute("**/api/v1/user/notice/fetch?*", failedRoute);
    await focusRefresh();
    await expect(popupDialog()).toBeVisible();

    // A response for a page hidden during revalidation must not recreate its dialog.
    let entered!: () => void, release!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const staleRows = await popups();
    const pendingRoute = async (route: Route) => {
      if (!isPopup(route.request().url())) return route.fallback();
      entered();
      await releasePromise;
      await route
        .fulfill({
          contentType: "application/json",
          body: JSON.stringify({ data: staleRows }),
        })
        .catch(() => {});
    };
    await page.route("**/api/v1/user/notice/fetch?*", pendingRoute);
    await page.clock.runFor(5001);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await enteredPromise;
    await expect(button("知道了")).toBeDisabled();
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(popupDialog()).toHaveCount(0);
    release();
    await page.unroute("**/api/v1/user/notice/fetch?*", pendingRoute);
    await page.clock.runFor(60000);
    await expect(popupDialog()).toHaveCount(0);
    await Promise.all([
      nextPopup(),
      page.evaluate(() => {
        Reflect.deleteProperty(document, "visibilityState");
        document.dispatchEvent(new Event("visibilitychange"));
      }),
    ]);
    await expect(popupDialog()).toBeVisible();
    notice = await get(popupId);
    await h.api(base + "/drop", 1, {
      id: notice.id,
      revision: notice.revision,
    });
    assert.deepEqual(await popups(), []);
    await focusRefresh();
    await expect(popupDialog()).toHaveCount(0);
    assert.ok(
      !(await readStorage(2)).some(
        (item) => item.id === popupId && item.revision === failedRevision,
      ),
    );
    assert.deepEqual(failures, []);
    console.log(
      "✓ open popups revalidate and withdraw on hide/delete; failed or hidden in-flight responses cannot be acknowledged or restore stale content",
    );
  }
  console.log("Notice management regression passed.");
} finally {
  await browser?.close();
  await server?.close();
  await h.dispose();
}
