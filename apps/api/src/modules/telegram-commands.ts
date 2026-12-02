import { z } from "zod";
import { subscriptionUrl } from "@xboard/contracts";
import type { Env } from "../env";
import { db } from "../lib";

const userId = z
  .number()
  .int()
  .min(1)
  .max(2 ** 52 - 1);
const textMessage = z.object({
  message_id: z.number().int().positive(),
  from: z.object({ id: userId, is_bot: z.literal(false) }),
  chat: z.object({
    id: z.number().int(),
    type: z.enum(["private", "group", "supergroup", "channel"]),
  }),
  text: z.string().max(4096),
});
const joinRequest = z.object({
  chat: z.object({
    id: z.number().int(),
    type: z.enum(["group", "supergroup", "channel"]),
  }),
  from: z.object({ id: userId, is_bot: z.literal(false) }),
});
interface Bot {
  id: number;
  username: string;
  origin: string;
  prefix: string;
  secret: string;
  send(method: string, data: object): Promise<void>;
}
interface BoundUser {
  email: string;
  token: string;
  u: number;
  d: number;
  transfer_enable: number;
}

function subscribeToken(input: string, prefix: string): string | null {
  try {
    const url = new URL(input);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    const parts = url.pathname.split("/");
    const tokens = url.searchParams.getAll("token");
    let token: string | undefined;
    if (url.pathname === "/api/v1/client/subscribe" && tokens.length === 1)
      token = tokens[0];
    if (parts.length === 3 && parts[1] === prefix && !tokens.length)
      token = parts[2];
    return token && /^[a-fA-F0-9]{32,64}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

// The claim, account change and stored reply share one D1 transaction. An older
// delivery cannot undo a later binding, including after a failed Telegram reply.
async function bindingCommand(
  env: Env,
  bot: Bot,
  chat: number,
  message: number,
  bind: boolean,
  arg?: string,
) {
  const d = db(env);
  const token = bind && arg ? subscribeToken(arg, bot.prefix) : null;
  const claim = `INSERT INTO telegram_binding_cursor(bot_id,chat_id,message_id,reply,pending)
    SELECT ?,?,?,${
      bind
        ? `CASE
      WHEN ? IS NULL THEN '参数有误，请携带订阅地址发送'
      WHEN ? IS NULL THEN '订阅地址无效'
      WHEN NOT EXISTS(SELECT 1 FROM v2_user WHERE token=? AND banned=0 AND archived_at IS NULL) THEN '用户不存在'
      WHEN EXISTS(SELECT 1 FROM v2_user WHERE token=? AND telegram_id IS NOT NULL) THEN '该账号已经绑定了Telegram账号'
      WHEN EXISTS(SELECT 1 FROM v2_user WHERE telegram_id=?) THEN '此 Telegram 账号已绑定其他账户'
      ELSE '绑定成功' END`
        : `CASE WHEN EXISTS(SELECT 1 FROM v2_user WHERE telegram_id=?)
      THEN '解绑成功' ELSE '请先绑定账号' END`
    },1
    WHERE EXISTS(SELECT 1 FROM telegram_config WHERE id=1 AND webhook_registered=1 AND webhook_secret=?)
    ON CONFLICT(bot_id,chat_id) DO UPDATE SET message_id=excluded.message_id,reply=excluded.reply,pending=1
    WHERE excluded.message_id>telegram_binding_cursor.message_id`;
  const claimArgs = bind ? [arg ?? null, token, token, token, chat] : [chat];
  const result = await d.batch([
    d.statement(claim, [bot.id, chat, message, ...claimArgs, bot.secret]),
    d.statement(
      bind
        ? "UPDATE v2_user SET telegram_id=? WHERE token=? AND telegram_id IS NULL AND changes()=1 AND " +
            "EXISTS(SELECT 1 FROM telegram_binding_cursor WHERE bot_id=? AND chat_id=? AND message_id=? AND reply='绑定成功')"
        : "UPDATE v2_user SET telegram_id=NULL WHERE telegram_id=? AND changes()=1 AND " +
            "EXISTS(SELECT 1 FROM telegram_binding_cursor WHERE bot_id=? AND chat_id=? AND message_id=? AND reply='解绑成功')",
      bind
        ? [chat, token, bot.id, chat, message]
        : [chat, bot.id, chat, message],
    ),
    d.statement(
      "SELECT reply FROM telegram_binding_cursor WHERE bot_id=? AND chat_id=? AND message_id=? AND pending=1",
      [bot.id, chat, message],
    ),
  ]);
  const row = result[2]?.results[0] as { reply?: string } | undefined;
  const reply = row?.reply;
  if (typeof reply === "string") {
    await bot.send("sendMessage", { chat_id: chat, text: reply });
    await d.run(
      "UPDATE telegram_binding_cursor SET pending=0 WHERE bot_id=? AND chat_id=? AND message_id=?",
      [bot.id, chat, message],
    );
  }
}

function startMessage(user: BoundUser | null): string {
  const intro =
    "🎉 欢迎使用 XBoard Telegram Bot！\n\n🤖 我是您的专属助手，可以帮助您：\n• 绑定您的 XBoard 账号\n• 查看流量使用情况\n• 获取最新订阅链接\n• 管理账号绑定状态";
  const guide = user
    ? "✅ 您已绑定账号：" +
      user.email +
      "\n\n📋 可用命令：\n/traffic - 查看流量使用情况\n/getlatesturl - 获取订阅链接\n/unbind - 解绑账号"
    : "🔗 请先绑定您的 XBoard 账号：\n1. 登录您的 XBoard 账户\n2. 复制您的订阅链接\n3. 发送 /bind + 订阅链接\n\n📋 可用命令：\n/bind [订阅链接] - 绑定账号";
  return intro + "\n\n" + guide + "\n\n💡 提示：所有命令都需要在私聊中使用";
}

export async function processTelegramUpdate(
  env: Env,
  update: { message?: unknown; chat_join_request?: unknown },
  bot: Bot,
) {
  const d = db(env);
  if (update.chat_join_request) {
    const parsed = joinRequest.safeParse(update.chat_join_request);
    if (!parsed.success) return;
    const { chat, from } = parsed.data;
    const allowed = await d.first(
      "SELECT id FROM v2_user WHERE telegram_id=? AND banned=0 AND archived_at IS NULL AND plan_id IS NOT NULL AND (expired_at IS NULL OR expired_at>unixepoch()) AND u<transfer_enable-d",
      [from.id],
    );
    await bot.send(
      allowed ? "approveChatJoinRequest" : "declineChatJoinRequest",
      { chat_id: chat.id, user_id: from.id },
    );
    return;
  }
  const parsed = textMessage.safeParse(update.message);
  if (!parsed.success) return;
  const { chat, from, text, message_id } = parsed.data;
  const match = /^\/(\w+)(?:@([A-Za-z0-9_]+))?(?:\s+(\S+))?\s*$/u.exec(
    text.trim(),
  );
  if (
    !match ||
    (match[2] && match[2].toLowerCase() !== bot.username.toLowerCase())
  )
    return;
  if (chat.type === "private" && chat.id !== from.id) return;
  const reply = (text: string) =>
    bot.send("sendMessage", {
      chat_id: chat.id,
      text,
      link_preview_options: { is_disabled: true },
    });
  if (chat.type !== "private") return reply("请在私聊中使用此命令");
  const command = match[1];
  if (command === "bind" || command === "unbind") {
    await bindingCommand(
      env,
      bot,
      chat.id,
      message_id,
      command === "bind",
      match[3],
    );
    return;
  }
  const user = await d.first<BoundUser>(
    "SELECT email,token,u,d,transfer_enable FROM v2_user WHERE telegram_id=? AND banned=0 AND archived_at IS NULL",
    [from.id],
  );
  if (command === "start") return reply(startMessage(user));
  if (command === "getlatesturl" || command === "traffic") {
    if (!user) return reply("请先绑定账号");
    if (command === "getlatesturl")
      return reply(
        "🔗 您的订阅链接：\n\n" +
          subscriptionUrl(bot.origin, user.token, bot.prefix),
      );
    const used = user.u + user.d,
      total = user.transfer_enable;
    const gb = (n: number) => (n / 1073741824).toFixed(2);
    return reply(
      `📊 流量使用情况\n\n已用流量：${gb(used)}G\n总流量：${gb(total)}G\n剩余流量：${gb(total - used)}G\n使用率：${(total ? (used / total) * 100 : 0).toFixed(2)}%`,
    );
  }
  return reply(
    "请使用以下命令：\n/bind - 绑定账号\n/traffic - 查看流量\n/getlatesturl - 获取最新链接",
  );
}
