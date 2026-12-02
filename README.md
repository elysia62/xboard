# Xboard Edge

参考 [Xboard](https://github.com/cedar2025/Xboard)，使用 Rust WASM、TypeScript 和 React 实现的 Cloudflare Workers 面板。用户端、管理端和 API 部署在同一个 Worker，使用 D1、KV 存储，共用一份 WASM。

## 功能

- 用户与套餐权益、续费码、流量统计、设备限制。
- VLESS、VMess、Shadowsocks（含 SS2022 AES）、Trojan、AnyTLS、Hysteria 2、SOCKS5、TUIC、Naive、HTTP/HTTPS。
- 多种客户端订阅格式、短订阅地址、自定义模板。
- 节点与机器管理、公告、知识库、后台任务。

不包含购买、支付、订单、钱包、邀请、工单和邮件发送。详细范围见 [对齐说明](docs/xboard-alignment.md)。

## Cloudflare 部署

约 120 个账号、30 个节点的日常部署建议使用 Workers Paid（最低 $5/月，超出包含量另计）。优化后，HTTP 模式下每人每天使用一个节点 2 小时、含清理及订阅的本地测算约 96,384 写/天，接近 D1 免费上限；4 小时则超过，CPU 和 WebSocket 另有边界，详见[容量测算](docs/free-tier-capacity.md)。

在 Cloudflare **Workers & Pages** 创建 Worker，连接本仓库或自己的 Fork，填写：

| 设置           | 值               |
| -------------- | ---------------- |
| Worker 名称    | `xboard`         |
| 生产分支       | `main`           |
| 项目根目录     | 仓库根目录       |
| Build command  | `bun run build`  |
| Deploy command | `bun run deploy` |

构建使用的 API Token 需要 **Workers Scripts、D1、Workers KV Storage** 的编辑权限。部署会自动创建或复用 D1、KV，并通过 Wrangler 应用唯一的建库文件 [0001_schema.sql](packages/database/migrations/0001_schema.sql)。

部署成功后，打开 Worker 地址进入用户端；管理端地址为 `https://你的域名/admin/`。如需自定义域名，在该 Worker 的 **Settings → Domains & Routes** 中添加 **Custom Domain**。

### 配置管理员

在 Worker 的 **Settings → Variables and Secrets** 中添加以下两项，**两项都必须勾选「加密」（Secret）**：

| 名称             | 值                                        | 加密 |
| ---------------- | ----------------------------------------- | ---- |
| `ADMIN_EMAIL`    | 管理员邮箱                                | 勾选 |
| `ADMIN_PASSWORD` | 至少 12 字符、UTF-8 不超过 128 字节的密码 | 勾选 |

保存并部署变量后，访问 `/admin/`，用上述邮箱和密码登录，首次登录会创建管理员。创建成功后可删除这两个 Secret，后续使用数据库中的账号登录。

### 开始使用

1. 在管理端创建权限组、套餐和节点，再给用户分配套餐。
2. 站点、订阅及机器接入地址使用当前访问域名，无需填写站点地址。在「系统设置」中可配置站点 Logo 和订阅路径（默认 `/s/`）。「Telegram 设置」提供机器人绑定引导和个人中心的讨论组链接。[Telegram 配置](docs/telegram.md)

## 文档

[套餐与续费](docs/managed-service.md) · [协议](docs/protocols.md) · [节点接入](docs/node-v2.md) · [订阅模板](docs/subscription-templates.md) · [架构](docs/architecture.md) · [数据库](docs/database.md) · [API](docs/api.md) · [测试](docs/testing.md)
