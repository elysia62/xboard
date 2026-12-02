import { Hono } from "hono";
import { z } from "zod";
import {
  telegramConfigInput,
  type TelegramConfig,
  type TelegramUserConfig,
} from "@xboard/contracts";
import type { AppEnv, Env } from "../env";
import { ApiError, body, constantEqual, db, randomToken } from "../lib";
import { processTelegramUpdate } from "./telegram-commands";

interface ConfigRow {
  bot_enable: number;
  bot_token: string;
  webhook_url: string;
  discuss_link: string;
  bot_username: string;
  webhook_secret: string;
  webhook_registered: number;
  site_origin: string;
  revision: number;
}

const empty: ConfigRow = {
  bot_enable: 0,
  bot_token: "",
  webhook_url: "",
  discuss_link: "",
  bot_username: "",
  webhook_secret: "",
  webhook_registered: 0,
  site_origin: "",
  revision: 0,
};
const hookPath = "/api/v1/guest/telegram/webhook";
const commands = [
  { command: "start", description: "开始使用" },
  { command: "bind", description: "绑定账号" },
  { command: "traffic", description: "查看流量" },
  { command: "getlatesturl", description: "获取订阅链接" },
  { command: "unbind", description: "解绑账号" },
];
async function config(env: Env): Promise<ConfigRow> {
  return (
    (await db(env).first<ConfigRow>(
      "SELECT * FROM telegram_config WHERE id=1",
    )) ?? empty
  );
}

function adminView(row: ConfigRow): TelegramConfig {
  return {
    telegram_bot_enable: !!row.bot_enable,
    telegram_webhook_url: row.webhook_url,
    telegram_discuss_link: row.discuss_link,
    has_token: !!row.bot_token,
    webhook_registered: !!row.webhook_registered,
    username: row.bot_username,
    revision: row.revision,
  };
}

export async function userTelegramConfig(
  env: Env,
): Promise<TelegramUserConfig> {
  const row = await db(env).first<
    Pick<ConfigRow, "bot_enable" | "discuss_link">
  >("SELECT bot_enable,discuss_link FROM telegram_config WHERE id=1");
  return {
    is_telegram: row?.bot_enable ? 1 : 0,
    telegram_discuss_link: row?.discuss_link ?? "",
  };
}

const changed = () =>
  new ApiError(
    409,
    "Telegram 设置已更改，请刷新后重试",
    "telegram_config_changed",
  );

async function callBot(
  token: string,
  method: string,
  data: object,
): Promise<unknown> {
  try {
    const response = await fetch(
      "https://api.telegram.org/bot" + token + "/" + method,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      },
    );
    if (response.ok && response.body) {
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let length = 0,
        result = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 65536) {
          await reader.cancel();
          throw Error();
        }
        result += decoder.decode(value, { stream: true });
      }
      const payload = JSON.parse(result + decoder.decode()) as {
        ok?: boolean;
        result?: unknown;
      };
      if (payload.ok === true) return payload.result;
    }
  } catch {
    /* Provider errors can contain the token or a user's subscription. */
  }
  throw new ApiError(
    502,
    "Telegram 请求失败，请稍后重试",
    "telegram_unavailable",
  );
}

async function identify(
  token: string,
): Promise<{ id: number; username: string }> {
  const bot = z
    .object({
      id: z.number().int().positive(),
      is_bot: z.literal(true),
      username: z.string().regex(/^[A-Za-z0-9_]{5,32}$/),
    })
    .safeParse(await callBot(token, "getMe", {}));
  if (!bot.success || String(bot.data.id) !== token.split(":")[0])
    throw new ApiError(502, "无法验证 Telegram 机器人身份");
  return bot.data;
}

export const telegramAdminRoutes = new Hono<AppEnv>();
telegramAdminRoutes.get("/config/telegram", async (c) =>
  c.json({ data: adminView(await config(c.env)) }),
);
telegramAdminRoutes.post("/config/telegram", async (c) => {
  const input = await body(c, telegramConfigInput);
  const old = await config(c.env);
  if (old.revision !== input.revision) throw changed();
  const token = input.telegram_bot_token ?? old.bot_token;
  if (input.telegram_bot_enable && !token)
    throw new ApiError(422, "请先填写机器人令牌");
  const tokenChanged = token !== old.bot_token;
  const resetHook =
    tokenChanged || input.telegram_webhook_url !== old.webhook_url;
  const username =
    tokenChanged && token
      ? (await identify(token)).username
      : token
        ? old.bot_username
        : "";
  const result = await db(c.env).run(
    `INSERT INTO telegram_config(id,bot_enable,bot_token,webhook_url,discuss_link,bot_username,webhook_secret,webhook_registered,site_origin,revision)
     VALUES(1,?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET
     bot_enable=excluded.bot_enable,bot_token=excluded.bot_token,webhook_url=excluded.webhook_url,
     discuss_link=excluded.discuss_link,bot_username=excluded.bot_username,webhook_secret=excluded.webhook_secret,
     webhook_registered=excluded.webhook_registered,site_origin=excluded.site_origin,revision=telegram_config.revision+1
     WHERE telegram_config.revision=?`,
    [
      +input.telegram_bot_enable,
      token,
      input.telegram_webhook_url,
      input.telegram_discuss_link,
      username,
      !token ? "" : resetHook ? randomToken() : old.webhook_secret,
      resetHook ? 0 : old.webhook_registered,
      resetHook ? "" : old.site_origin,
      input.revision,
    ],
  );
  if (!result.meta.changes) throw changed();
  return c.json({ data: adminView(await config(c.env)) });
});
telegramAdminRoutes.post("/config/setTelegramWebhook", async (c) => {
  const input = await body(
    c,
    z.strictObject({ revision: z.number().int().nonnegative() }),
  );
  const row = await config(c.env);
  if (row.revision !== input.revision) throw changed();
  if (!row.bot_token) throw new ApiError(422, "请先填写机器人令牌");
  const origin = c.get("site").app_url;
  const base = (row.webhook_url || origin).replace(/\/+$/, "");
  const webhookUrl = base.endsWith(hookPath) ? base : base + hookPath;
  if (new URL(webhookUrl).protocol !== "https:")
    throw new ApiError(422, "请填写 HTTPS Webhook 基础地址");
  const bot = await identify(row.bot_token);
  await callBot(row.bot_token, "setMyCommands", { commands });
  await callBot(row.bot_token, "setWebhook", {
    url: webhookUrl,
    secret_token: row.webhook_secret,
    allowed_updates: ["message", "chat_join_request"],
  });
  const result = await db(c.env).run(
    "UPDATE telegram_config SET bot_username=?,webhook_registered=1,site_origin=?,revision=revision+1 WHERE id=1 AND revision=?",
    [bot.username, origin, row.revision],
  );
  if (!result.meta.changes) throw changed();
  return c.json({
    data: { success: true, webhook_url: webhookUrl, webhook_base_url: base },
  });
});

export const telegramUserRoutes = new Hono<AppEnv>();
telegramUserRoutes.get("/telegram/getBotInfo", async (c) => {
  const row = await db(c.env).first<{ bot_username: string }>(
    "SELECT bot_username FROM telegram_config WHERE id=1 AND bot_enable=1",
  );
  if (!row?.bot_username) throw new ApiError(404, "Telegram 绑定未启用");
  return c.json({ data: { username: row.bot_username } });
});

export const telegramGuestRoutes = new Hono<AppEnv>();
telegramGuestRoutes.post("/telegram/webhook", async (c) => {
  const row = await config(c.env);
  const secret = c.req.header("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (
    !row.webhook_registered ||
    !row.webhook_secret ||
    !constantEqual(row.webhook_secret, secret)
  )
    throw new ApiError(
      403,
      "Telegram 回调凭据无效",
      "invalid_telegram_webhook",
    );
  const update = await body(
    c,
    z.object({
      update_id: z.number().int().nonnegative(),
      message: z.unknown().optional(),
      chat_join_request: z.unknown().optional(),
    }),
  );
  await processTelegramUpdate(c.env, update, {
    id: Number(row.bot_token.split(":")[0]),
    username: row.bot_username,
    origin: row.site_origin,
    prefix: c.get("site").subscribe_path,
    secret: row.webhook_secret,
    send: async (method, data) => {
      await callBot(row.bot_token, method, data);
    },
  });
  return c.json({ ok: true });
});
