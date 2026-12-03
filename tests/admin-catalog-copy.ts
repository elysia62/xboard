import type { AdminPlan, MachineDirectory, Plan } from "@xboard/api-client";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { A, U, harness, now } from "./harness.ts";
import { browserOptions, serveWorker } from "./worker-server.ts";

const withBrowser = process.argv.includes("--browser");
const h = await harness(2, {}, { assets: withBrowser });
const directory = A + "/server/machine/fetch?details=1";
const match = "Page-two_%";
const term = encodeURIComponent(match.toLowerCase());
const marker = (index: number) => ({
  cpu: index === 1 ? 85 : 84.9,
  mem: { used: index === 2 ? 90 : 89, total: 100 },
  disk: { used: index === 3 ? 90 : 89, total: 100 },
  swap: { used: 0, total: 0 },
  updated_at: now(),
});

try {
  await h.run(
    "WITH RECURSIVE seed(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM seed WHERE x<54) INSERT INTO v2_plan(id,name,group_id,transfer_enable) SELECT 100+x,CASE WHEN x=54 THEN ? ELSE 'Plan '||x END,1,10000 FROM seed",
    match,
  );
  await h.run(
    "WITH RECURSIVE seed(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM seed WHERE x<54) INSERT INTO v2_server_route(id,remarks,match,action) SELECT x,CASE WHEN x=54 THEN ? ELSE 'Route '||x END,'[\"example.test\"]','block' FROM seed",
    match,
  );
  await h.run(
    "WITH RECURSIVE seed(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM seed WHERE x<14) INSERT INTO v2_server_machine(id,name,notes,token_hash,is_active,last_seen_at) SELECT x,'Machine '||x,CASE WHEN x=2 THEN 'Branch_%' ELSE NULL END,printf('%064x',x),x!=4,CASE WHEN x<=2 THEN unixepoch()-240 WHEN x IN(3,4) THEN unixepoch()-310 ELSE NULL END FROM seed",
  );
  for (let i = 1; i <= 3; i++)
    await h.run(
      "UPDATE v2_server_machine SET load_status=? WHERE id=?",
      JSON.stringify(marker(i)),
      i,
    );
  await h.run(
    "INSERT INTO v2_server(id,type,name,host,port,server_port,group_ids,machine_id) VALUES(1,'trojan','Machine node','node.example.test',443,443,'[1]',2)",
  );
  for (const [path, name] of [
    ["/plan/fetch", "name"],
    ["/server/route/fetch", "remarks"],
  ] as const) {
    assert.equal(
      (await h.api<Record<string, string>[]>(A + path, 1)).some(
        (row) => row[name] === match,
      ),
      false,
    );
    assert.equal(
      (await h.api<Record<string, string>[]>(A + path + "?page=2", 1)).some(
        (row) => row[name] === match,
      ),
      true,
    );
    assert.deepEqual(
      (
        await h.api<Record<string, string>[]>(A + path + "?search=" + term, 1)
      ).map((row) => row[name]),
      [match],
    );
    assert.deepEqual(
      (await h.api<Record<string, string>[]>(A + path + "?search=%25", 1)).map(
        (row) => row[name],
      ),
      [match],
    );
    await h.api<Record<string, string>[]>(
      A + path + "?search=" + "x".repeat(101),
      1,
      undefined,
      422,
    );
    await h.api<Record<string, string>[]>(
      A + path + "?search=" + term,
      2,
      undefined,
      403,
    );
  }
  const plan = { id: 154, name: match, group_id: 1, transfer_enable: 10000 };
  await h.api(A + "/plan/save", 1, { ...plan, tags: ["专线", "测试"] });
  await h.api(A + "/plan/save", 1, plan);
  assert.deepEqual(
    (await h.api<AdminPlan[]>(A + "/plan/fetch?search=" + term, 1))[0]!.tags,
    ["专线", "测试"],
  );
  await h.grant(2, { plan_id: 154 });
  assert.deepEqual((await h.api<Plan[]>(U + "/plan/fetch", 2))[0]!.tags, [
    "专线",
    "测试",
  ]);
  const occupied = (
    await h.api<AdminPlan[]>(A + "/plan/fetch?search=" + term, 1)
  )[0]!;
  assert.equal(occupied.users_count, 1);
  assert.equal(occupied.active_count, 1);
  assert.equal(
    "users_count" in (await h.api<Plan[]>(U + "/plan/fetch", 2))[0]!,
    false,
  );
  await h.api(A + "/plan/save", 1, { ...plan, tags: [] });
  assert.deepEqual((await h.api<Plan[]>(U + "/plan/fetch", 2))[0]!.tags, []);
  const stats = { total: 14, online: 2, offline: 11, high_load: 3, nodes: 1 };
  const machines = await h.api<MachineDirectory>(directory, 1);
  assert.equal(machines.items.length, 10);
  assert.deepEqual(machines.summary, stats);
  const queried = async (query: string, ids: number[]) => {
    const data = await h.api<MachineDirectory>(directory + "&" + query, 1);
    assert.deepEqual(
      data.items.map((row) => row.id),
      ids,
    );
    assert.equal(data.total, ids.length);
    assert.deepEqual(data.summary, stats);
  };
  await queried("search=SID%3A2", [2]);
  await queried("search=BRANCH_%25", [2]);
  await queried("nodes=high_load", [3, 2, 1]);
  await queried(
    "status=online&status=offline&nodes=with_nodes&nodes=high_load",
    [3, 2, 1],
  );
  await queried("status=online&nodes=with_nodes", [2]);
  await queried("status=inactive&nodes=idle_nodes", [4]);
  await h.api<MachineDirectory>(
    directory + "&status=archived",
    1,
    undefined,
    422,
  );
  await h.api<MachineDirectory>(directory, 2, undefined, 403);
  console.log(
    "✓ Catalog search spans pages and treats wildcard characters literally; plan tags and complete machine statistics and multi-filters persist in D1",
  );
  if (withBrowser) await browse();
} finally {
  await h.dispose();
}

async function browse() {
  const errors: string[] = [];
  const server = await serveWorker({
    worker: () => h.mf,
    onError: (error) => errors.push(String(error)),
  });
  let browser;
  try {
    browser = await chromium.launch(browserOptions);
    await mkdir("build/ui-alignment", { recursive: true });
    for (const width of [1440, 390]) {
      const context = await browser.newContext({
        viewport: { width, height: width === 1440 ? 1000 : 844 },
        ...(width === 390 ? { isMobile: true, hasTouch: true } : {}),
      });
      try {
        await context.addCookies([
          {
            name: "xboard_session",
            value: h.tokens[0]!,
            url: server.origin,
            httpOnly: true,
            sameSite: "Strict",
          },
        ]);
        const page = await context.newPage();
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/*", (route) =>
          new URL(route.request().url()).origin === server.origin
            ? route.continue()
            : route.abort(),
        );
        const snap = async (name: string) => {
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
            "Horizontal overflow at " + name + " " + width,
          );
          await page.screenshot({
            path: `build/ui-alignment/verified-copy-${name}-${width}.png`,
            animations: "disabled",
          });
        };
        await page.goto(server.origin + "/admin/plans");
        const findPlan = page.getByRole("searchbox", { name: "搜索套餐" });
        await findPlan.fill(match);
        await expect(
          page.getByRole("row").filter({ hasText: match }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "添加套餐", exact: true })
          .click();
        const editor = page.getByRole("dialog", {
          name: "添加套餐",
          exact: true,
        });
        const name = "Catalog " + width;
        await editor.getByPlaceholder("请输入套餐名称").fill(name);
        await editor.getByPlaceholder("输入标签后按回车确认").fill("测试");
        await editor.getByPlaceholder("输入标签后按回车确认").press("Enter");
        await editor.getByRole("button", { name: "添加分组" }).click();
        const group = page.getByRole("dialog", {
          name: "创建权限组",
          exact: true,
        });
        await group
          .getByLabel("组名称", { exact: true })
          .fill("Catalog-" + width);
        await group.getByRole("button", { name: "创建权限组" }).click();
        await expect(group).toHaveCount(0);
        await expect(
          editor.getByLabel("服务器分组").locator("option:checked"),
        ).toHaveText("Catalog-" + width);
        await editor.getByLabel("流量", { exact: true }).fill("340");
        await editor.getByRole("button", { name: "使用模板" }).click();
        const description = editor.getByLabel("套餐说明", { exact: true });
        await expect(description).toHaveValue(/流量：\{\{transfer\}\} GB/);
        await expect(description).toHaveValue(/7×24小时技术支持$/);
        await description.fill(
          (await description.inputValue()).replace("{{transfer}}", "340"),
        );
        await editor.getByRole("button", { name: "显示预览" }).click();
        await expect(
          editor.getByRole("heading", { name: "套餐详情" }),
        ).toBeVisible();
        await snap("plan-form");
        await editor.getByRole("button", { name: "提交" }).click();
        await expect(editor).toHaveCount(0);
        await findPlan.fill(name);
        const planRow = page.getByRole("row").filter({ hasText: name });
        await expect(planRow).toContainText("有效期内用户 0");
        await snap("plan-list");
        await planRow.getByRole("button", { name: "编辑" }).click();
        const reopened = page.getByRole("dialog", { name: "编辑套餐" });
        await expect(
          reopened.getByRole("button", { name: "删除标签 测试" }),
        ).toBeVisible();
        await expect(
          reopened.getByLabel("套餐说明", { exact: true }),
        ).toHaveValue(/340 GB/);
        await reopened.getByRole("button", { name: "取消" }).click();

        await page.goto(server.origin + "/admin/node-routes");
        const findRoute = page.getByRole("searchbox", { name: "搜索路由" });
        await findRoute.fill(match);
        await expect(
          page.getByRole("row").filter({ hasText: match }),
        ).toContainText("匹配1条规则");
        await page.getByRole("button", { name: "添加路由" }).click();
        const route = page.getByRole("dialog", { name: "创建路由" });
        await route.getByPlaceholder("请输入备注").fill(name);
        await route
          .getByLabel("匹配规则")
          .fill("one.example.test\ntwo.example.test");
        await route.getByLabel("动作").selectOption("dns");
        await route.getByPlaceholder("请输入DNS服务器").fill("1.1.1.1");
        await snap("route-form");
        await route.getByRole("button", { name: "确认" }).click();
        await expect(route).toHaveCount(0);
        await findRoute.fill(name);
        const routed = page.getByRole("row").filter({ hasText: name });
        await expect(routed).toContainText("DNS: 1.1.1.1");
        await expect(routed).toContainText("匹配2条规则");

        await page.goto(server.origin + "/admin/machines");
        const summary = page.getByLabel("服务器统计");
        await expect(summary).toContainText("服务器总数14");
        await page.getByRole("searchbox", { name: "搜索服务器" }).fill("sid:2");
        await expect(
          page.getByRole("row").filter({ hasText: "Machine 2" }),
        ).toContainText("已承载节点");
        await page.getByRole("button", { name: "重置", exact: true }).click();
        await page.locator('summary[aria-label="状态"]').click();
        await page.getByRole("checkbox", { name: "在线", exact: true }).check();
        await page.getByRole("checkbox", { name: "离线", exact: true }).check();
        await page.locator('summary[aria-label="节点"]').click();
        await page
          .getByRole("checkbox", { name: "高负载", exact: true })
          .check();
        await page
          .getByRole("checkbox", { name: "已承载节点", exact: true })
          .check();
        await page.locator('summary[aria-label="节点"]').click();
        await expect(page.locator("tbody tr")).toHaveCount(3);
        await expect(summary).toContainText("离线/失联11");
        if (width === 390) {
          const cards = await summary
            .locator(":scope > div")
            .evaluateAll((items) =>
              items.map((item) => item.getBoundingClientRect().y),
            );
          assert.equal(cards[0], cards[1]);
          assert.equal(cards[2], cards[3]);
          assert.ok(cards[0]! < cards[2]! && cards[2]! < cards[4]!);
        }
        await snap("machine-list");
        // A heartbeat from another session appears when a returning administrator focuses the page.
        await h.run(
          "UPDATE v2_server_machine SET last_seen_at=unixepoch() WHERE id=14",
        );
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await expect(summary).toContainText("在线服务器3");
        await h.run(
          "UPDATE v2_server_machine SET last_seen_at=NULL WHERE id=14",
        );

        await page
          .getByRole("button", { name: "添加服务器", exact: true })
          .click();
        const machine = page.getByRole("dialog", { name: "新建服务器" });
        await expect(machine.getByPlaceholder("例如 HK-01")).toBeVisible();
        await expect(machine).toContainText(
          "禁用后 xboard-node 将不再使用此服务器。",
        );
        await snap("machine-form");
      } finally {
        await context.close();
      }
    }
    assert.deepEqual(errors, []);
    console.log(
      "✓ Desktop and 390px admin catalog flows: plan tags, inline group, Markdown preview/reopen, route action form, and machine statistics and multi-filters",
    );
  } finally {
    await browser?.close();
    await server.close();
  }
}
