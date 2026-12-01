# Xboard Edge

参考 [Xboard](https://github.com/cedar2025/Xboard)，使用 Rust WASM、TypeScript 和 React 实现套餐分配、续费码、订阅与节点管理。

用户端 `/`、管理端 `/admin/`、API 和定时任务部署在同一个 Cloudflare Worker，使用 D1 和 KV 存储。浏览器与 Worker 共用一份 WASM。

## Cloudflare 部署

连接 GitHub 仓库 `elysia62/xboard`，配置：

| 设置           | 值               |
| -------------- | ---------------- |
| Worker 名称    | `xboard`         |
| 生产分支       | `main`           |
| 项目根目录     | 仓库根目录       |
| Build command  | `bun run build`  |
| Deploy command | `bun run deploy` |

关闭非生产分支构建。Node 和 Bun 版本由仓库自动指定，依赖由构建脚本安装，部署脚本自动创建或复用 D1、KV。

账号权限与首次管理员登录见 [部署说明](docs/deployment.md)。

## 功能

- 用户与套餐权益、续费码、流量统计、设备限制。
- VLESS、VMess、Shadowsocks（含 SS2022 AES）、Trojan、AnyTLS、Hysteria 2、SOCKS5、TUIC、Naive、HTTP/HTTPS。
- 多种客户端订阅格式、短订阅地址、自定义模板。
- 节点与机器管理、公告、知识库、邮件通知、后台任务。

不包含购买、支付、订单、钱包、邀请、工单和可编辑邮件模板。详细范围见 [对齐说明](docs/xboard-alignment.md)。

## 文档

[部署](docs/deployment.md) · [套餐与续费](docs/managed-service.md) · [协议](docs/protocols.md) · [订阅模板](docs/subscription-templates.md) · [架构](docs/architecture.md) · [数据库](docs/database.md) · [API](docs/api.md) · [测试](docs/testing.md)
