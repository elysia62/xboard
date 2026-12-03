import { required } from "./test-types.ts";
import type { SubscribeInfo } from "@xboard/api-client";
import assert from "node:assert/strict";
import { A, U, harness } from "./harness.ts";

const token = "123456789:example_bot_token_only_for_local_test";
const link = "https://t.me/example_discussion";
let secret = "",
  failReply = false,
  failHook = false;
const messages: string[] = [],
  approvals: [string, number, number][] = [],
  methods: string[] = [];
const withBrowser = process.argv.includes("--browser");
const h = await harness(
  3,
  {},
  {
    assets: withBrowser,
    site: { subscribe_path: "feed" },
    outboundService: async (request: Request) => {
      const url = new URL(request.url);
      assert.equal(url.origin, "https://api.telegram.org");
      const method = url.pathname.split("/").pop()!;
      assert.equal(url.pathname, "/bot" + token + "/" + method);
      const data = (await request.json()) as {
        commands?: { command: string; description: string }[];
        url?: string;
        secret_token?: string;
        text?: string;
        chat_id?: number;
        user_id?: number;
      };
      methods.push(method);
      let result: unknown = true;
      switch (method) {
        case "getMe":
          result = { id: 123456789, is_bot: true, username: "examplePanelBot" };
          break;
        case "setMyCommands":
          assert.deepEqual(
            required(data.commands).map((x) => x.command),
            ["start", "bind", "traffic", "getlatesturl", "unbind"],
          );
          break;
        case "setWebhook":
          if (failHook)
            return Response.json(
              { ok: false, description: "private provider response " + token },
              { status: 500 },
            );
          assert.equal(
            data.url,
            "https://panel.example.test/api/v1/guest/telegram/webhook",
          );
          assert.match(required(data.secret_token), /^[a-f0-9]{64}$/);
          secret = required(data.secret_token);
          break;
        case "sendMessage":
          if (failReply) return Response.json({ ok: false }, { status: 500 });
          messages.push(required(data.text));
          break;
        case "approveChatJoinRequest":
        case "declineChatJoinRequest":
          approvals.push([
            method,
            required(data.chat_id),
            required(data.user_id),
          ]);
          break;
        default:
          throw Error("unexpected method");
      }
      return Response.json({ ok: true, result });
    },
  },
);
const endpoint = A + "/config/telegram",
  hook = "/api/v1/guest/telegram/webhook";
const command = (
  message_id: number,
  chat: number,
  text: string,
  extra: Record<string, unknown> = {},
) => ({
  update_id: message_id,
  message: {
    message_id,
    chat: { id: chat, type: "private" },
    from: { id: chat, is_bot: false },
    text,
    ...extra,
  },
});
const callbacks = async (data: object, status = 200, credential = secret) => {
  const response = await h.request(hook, 0, data, {
    "X-Telegram-Bot-Api-Secret-Token": credential,
  });
  assert.equal(response.status, status, await response.text());
};
const chat1 = 9876543210,
  chat2 = 1234567890;
try {
  await h.grant(2);
  const args = {
    telegram_bot_enable: false,
    telegram_webhook_url: "https://panel.example.test",
    telegram_discuss_link: link,
    revision: 0,
  };
  await h.api<import("@xboard/contracts").TelegramConfig>(
    endpoint,
    2,
    undefined,
    403,
  );
  await h.api<{ username: string }>(
    U + "/telegram/getBotInfo",
    2,
    undefined,
    404,
  );
  const blank = await h.api<import("@xboard/contracts").TelegramUserConfig>(
    U + "/comm/config",
    2,
  );
  assert.equal(blank.is_telegram, 0);
  assert.equal(blank.telegram_discuss_link, "");
  await h.api<import("@xboard/contracts").TelegramConfig>(
    endpoint,
    1,
    { ...args, telegram_bot_enable: true },
    422,
  );
  await h.api<import("@xboard/contracts").TelegramConfig>(
    endpoint,
    1,
    { ...args, telegram_bot_token: "wrong" },
    422,
  );
  const groupOnly = await h.api<import("@xboard/contracts").TelegramConfig>(
    endpoint,
    1,
    args,
  );
  assert.equal(groupOnly.revision, 1);
  assert.equal(
    (
      await h.api<import("@xboard/contracts").TelegramUserConfig>(
        U + "/comm/config",
        2,
      )
    ).telegram_discuss_link,
    link,
  );
  const enabled = await h.api<import("@xboard/contracts").TelegramConfig>(
    endpoint,
    1,
    {
      ...args,
      telegram_bot_enable: true,
      telegram_bot_token: token,
      revision: 1,
    },
  );
  assert.equal(JSON.stringify(enabled).includes(token), false);
  assert.equal(enabled.has_token, true);
  assert.equal(enabled.username, "examplePanelBot");
  await h.api<import("@xboard/contracts").TelegramConfig>(
    endpoint,
    1,
    args,
    409,
  );
  const botInfo = await h.api<{ username: string }>(
    U + "/telegram/getBotInfo",
    2,
  );
  assert.equal(botInfo.username, "examplePanelBot");
  await callbacks(command(1, chat1, "/start"), 403, "forged");
  failHook = true;
  const failed = await h.request(A + "/config/setTelegramWebhook", 1, {
    revision: 2,
  });
  assert.equal(failed.status, 502);
  assert.equal((await failed.text()).includes(token), false);
  failHook = false;
  const registered = await h.api<{ success: boolean; webhook_url: string }>(
    A + "/config/setTelegramWebhook",
    1,
    {
      revision: 2,
    },
  );
  assert.ok(registered.success);
  assert.equal(registered.webhook_url.includes(secret), false);
  const subscribe = (await h.api<SubscribeInfo>(U + "/getSubscribe", 2))
    .subscribe_url;
  const third = (await h.api<SubscribeInfo>(U + "/getSubscribe", 3))
    .subscribe_url;
  const alias = new URL(subscribe);
  alias.hostname = "other-domain-for-the-same-worker.test";
  const message = command(2, chat1, "/bind@examplePanelBot " + alias);
  await callbacks(message, 403, "wrong");
  assert.equal(
    (await h.api<import("@xboard/api-client").UserProfile>(U + "/info", 2))
      .telegram_id,
    null,
  );
  await callbacks(command(1, chat1, "/start"));
  assert.match(messages.at(-1)!, /请先绑定/);
  await callbacks(
    command(1, chat1, "/bind " + subscribe, {
      chat: { id: -1, type: "group" },
    }),
  );
  assert.equal(messages.at(-1), "请在私聊中使用此命令");
  const count = messages.length;
  await callbacks(command(1, chat1, "/bind@AnotherBot " + subscribe));
  await callbacks(
    command(1, chat1, "/bind " + subscribe, {
      from: { id: chat2, is_bot: false },
    }),
  );
  assert.equal(messages.length, count);
  const foreign = new URL(subscribe);
  foreign.protocol = "ftp:";
  await callbacks(command(1, chat1, "/bind " + foreign));
  assert.equal(messages.at(-1), "订阅地址无效");
  failReply = true;
  await callbacks(message, 502);
  failReply = false;
  assert.equal(
    (await h.api<import("@xboard/api-client").UserProfile>(U + "/info", 2))
      .telegram_id,
    chat1,
  );
  await callbacks(message);
  assert.equal(messages.at(-1), "绑定成功");
  const sent = messages.length;
  await callbacks(message);
  assert.equal(messages.length, sent);
  await callbacks(command(3, chat2, "/bind " + subscribe));
  assert.equal(messages.at(-1), "该账号已经绑定了Telegram账号");
  await callbacks(command(4, chat1, "/bind " + third));
  assert.match(messages.at(-1)!, /已绑定其他/);
  await callbacks(command(5, chat1, "/getlatesturl"));
  assert.ok(messages.at(-1)!.endsWith(subscribe));
  await callbacks(command(6, chat1, "/traffic"));
  assert.match(messages.at(-1)!, /剩余流量/);
  const join = (id: number) => ({
    update_id: 7,
    chat_join_request: {
      chat: { id: -10022, type: "supergroup" },
      from: { id, is_bot: false },
    },
  });
  await callbacks(join(chat1));
  await callbacks(join(chat2));
  assert.deepEqual(
    approvals.map((row) => row[0]),
    ["approveChatJoinRequest", "declineChatJoinRequest"],
  );
  await h.run("UPDATE v2_user SET u=transfer_enable WHERE id=2");
  await callbacks(join(chat1));
  assert.equal(approvals.at(-1)![0], "declineChatJoinRequest");
  await callbacks(command(8, chat1, "/unbind"));
  assert.equal(messages.at(-1), "解绑成功");
  assert.equal(
    (await h.api<import("@xboard/api-client").UserProfile>(U + "/info", 2))
      .telegram_id,
    null,
  );
  await callbacks(message);
  assert.equal(
    (await h.api<import("@xboard/api-client").UserProfile>(U + "/info", 2))
      .telegram_id,
    null,
  );
  const token3 = new URL(third).pathname.split("/").pop();
  await callbacks(
    command(
      9,
      chat1,
      "/bind https://panel.example.test/api/v1/client/subscribe?token=" +
        token3,
    ),
  );
  assert.equal(
    (await h.api<import("@xboard/api-client").UserProfile>(U + "/info", 3))
      .telegram_id,
    chat1,
  );
  await callbacks(command(8, chat1, "/unbind"));
  assert.equal(
    (await h.api<import("@xboard/api-client").UserProfile>(U + "/info", 3))
      .telegram_id,
    chat1,
  );
  await h.api<import("@xboard/contracts").TelegramConfig>(endpoint, 1, {
    ...args,
    revision: 3,
    telegram_bot_token: "",
    telegram_discuss_link: "",
  });
  await callbacks(command(10, chat1, "/unbind"), 403);
  assert.equal(
    (
      await h.api<import("@xboard/contracts").TelegramUserConfig>(
        U + "/comm/config",
        2,
      )
    ).is_telegram,
    0,
  );
  assert.equal(
    (
      await h.api<import("@xboard/contracts").TelegramUserConfig>(
        U + "/comm/config",
        2,
      )
    ).telegram_discuss_link,
    "",
  );
  assert.equal(methods.includes("sendMessage"), true);
  if (withBrowser) {
    const { chromium, expect } = await import("@playwright/test");
    const { serveWorker, browserOptions } = await import("./worker-server.ts");
    const server = await serveWorker({ worker: () => h.mf });
    const browser = await chromium.launch(browserOptions);
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
      });
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === server.origin
          ? route.continue()
          : route.abort(),
      );
      const logIn = (id: number) =>
        context.addCookies([
          {
            name: "xboard_session",
            value: required(h.tokens[id - 1]),
            url: server.origin,
            httpOnly: true,
          },
        ]);
      const page = await context.newPage();
      await logIn(2);
      await page.goto(server.origin + "/profile");
      await expect(
        page.getByRole("heading", { name: "修改密码" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "绑定 Telegram" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Telegram 讨论组" }),
      ).toHaveCount(0);
      await logIn(1);
      await page.goto(server.origin + "/admin/config/system");
      await page
        .getByRole("button", { name: "Telegram设置", exact: true })
        .click();
      await page.getByLabel("机器人令牌", { exact: true }).fill(token);
      await page.getByLabel("启用Telegram绑定引导").check();
      await page.getByLabel("群组链接", { exact: true }).fill(link);
      await expect(page.getByText("已自动保存", { exact: true })).toBeVisible();
      await expect(page.getByLabel("机器人令牌", { exact: true })).toHaveValue(
        "",
      );
      await page.getByRole("button", { name: "一键设置", exact: true }).click();
      await expect(
        page.getByText("Webhook 设置成功", { exact: true }),
      ).toBeVisible();
      await logIn(3);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(server.origin + "/profile");
      await expect(
        page.getByRole("button", { name: "已绑定", exact: true }),
      ).toBeDisabled();
      await expect(
        page.getByRole("link", { name: "立即加入" }),
      ).toHaveAttribute("href", link);
      await callbacks(command(11, chat1, "/unbind"));
      await page.reload();
      await page.getByRole("button", { name: "立即开始", exact: true }).click();
      await expect(page.getByRole("dialog")).toContainText(
        "/bind " + server.origin + "/feed/",
      );
      await page.getByRole("button", { name: "我知道了", exact: true }).click();
      await page.goto(server.origin + "/subscription");
      await expect(
        page.getByRole("button", { name: /一键订阅/ }),
      ).toBeVisible();
      await expect(page.getByText("高级订阅", { exact: true })).toHaveCount(0);
    } finally {
      await browser.close();
      await server.close();
    }
    console.log(
      "✓ browser admin saves and registers bot, mobile account shows bound/unbound states, disabled settings hide both cards",
    );
  }
  console.log(
    "✓ Telegram guide and settings, authenticated callback, binding, retry and replay, unlink, traffic, subscription, group admissions and token removal (isolated Bot API mock)",
  );
} finally {
  await h.dispose();
}
