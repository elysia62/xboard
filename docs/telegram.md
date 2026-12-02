# Telegram

管理员在「系统设置 → Telegram设置」填入 BotFather 的机器人令牌，等到出现「已自动保存」。「一键设置」向 Telegram 注册命令和 Webhook。留空 Webhook Base URL 时，Worker 使用当前站点的 HTTPS 域名，也可以填写指向这个 Worker 的自定义 HTTPS 地址。令牌保存在 D1 的专用配置表中，页面只显示是否已经保存。启用「启用Telegram绑定引导」后，用户可以在个人中心找到绑定入口。

用户在「个人中心 → 绑定 Telegram → 立即开始」打开机器人私聊，把页面显示的 `/bind 订阅地址` 发送给机器人。点击指令可以复制它。绑定成功时个人中心显示「已绑定」。在同一机器人的私聊中发送 `/unbind` 即可解绑。每个面板账户与一个 Telegram 账户绑定，同一 Telegram 账户只能绑定一个面板账户。

| 机器人指令       | 作用                                   |
| ---------------- | -------------------------------------- |
| `/start`         | 显示绑定步骤或已绑定账户及可用指令     |
| `/bind 订阅地址` | 绑定持有该订阅地址的账户               |
| `/traffic`       | 查询已用流量、总额度、剩余额度和使用率 |
| `/getlatesturl`  | 获取当前订阅地址                       |
| `/unbind`        | 解除当前 Telegram 账户的绑定           |

「群组链接」与绑定引导独立。填写群组链接后，个人中心显示「Telegram 讨论组 → 立即加入」。清空链接会隐藏卡片。对于需要入群审批的群，Telegram 将申请发给具有邀请权限的管理员机器人，Worker 根据申请人的面板绑定、当前套餐、有效期和剩余流量决定批准或拒绝。

管理接口为 `GET/POST /api/v2/admin/config/telegram` 和 `POST /api/v2/admin/config/setTelegramWebhook`。保存和注册时提交最新的 `revision`。保存时省略 `telegram_bot_token` 会保留令牌，显式传入空字符串会清除令牌。用户配置来自 `GET /api/v1/user/comm/config`，机器人名称来自 `GET /api/v1/user/telegram/getBotInfo`。回调入口 `POST /api/v1/guest/telegram/webhook` 校验 Telegram 的 `X-Telegram-Bot-Api-Secret-Token` 请求头。D1 按机器人与私聊的消息编号保留最新一条绑定操作，重复投递可以补发未送达的确认消息。

用户页面与指令参照当前固定版本的默认主题和 Telegram 核心插件。机器人请求在本地 workerd 集成测试中由模拟 Bot API 应答。[默认主题](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/theme/Xboard/assets/umi.js) · [Telegram 插件](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/plugins-core/Telegram/Plugin.php) · [Telegram Webhook 参数](https://core.telegram.org/bots/api#setwebhook)
