# Xboard Edge

使用 Rust stable / edition 2024、wasm-bindgen、TypeScript strict、Bun、Cloudflare Workers / Static Assets / D1 / KV 和 React / Vite 实现 Xboard 的核心面板。用户端、管理端、API 和 Cron 一起部署到同一个 Worker，分别使用 `/`、`/admin/`、`/api/*`，静态资源由 Workers Static Assets 提供；Bun 用于依赖管理、开发与构建，Worker 的实际运行时是 workerd。

参考 [cedar2025/Xboard](https://github.com/cedar2025/Xboard/tree/d826a3b32f73bde24acce2a3ab033c6538ce121d)，固定核查版本为 `d826a3b32f73bde24acce2a3ab033c6538ce121d`；本地 CDT-Monitor 提供了 Cloudflare Git 自动部署、构建、WASM 特性处理和 workerd 测试的工程参考。

本项目只采用「管理员分配套餐 → 用户凭优惠码续费 → 获取订阅 → 节点下发与上报」的业务流程。邀请、购买、订单、钱包、支付、佣金及退款模块已移除，没有商业模式开关。项目尚未发布，数据库以全新安装为基线，不创建这些业务的历史表或冻结层。详见 [范围与上游差异](docs/xboard-alignment.md)。

## 项目结构

```text
apps/
  api/                       唯一 Worker 入口、Hono API、静态路由、Cron、配置
    src/modules/             身份、套餐权益、续费码、订阅、节点、机器、内容
    src/jobs/                重置、清理、邮件及执行监控
  user-web/                  用户 React 应用，挂载 /
  admin-web/                 管理 React 应用，挂载 /admin/
  web/                       公共静态配置与合并资源目录，不是独立部署项目
packages/
  contracts/                 Zod 校验和共享 DTO
  database/                  D1 封装、首次安装基线、生成的 schema.sql
  wasm/                      Workers / 浏览器 WASM 包装与产物
  api-client/                统一 fetch 客户端
  ui/                        两端共享 React 组件与样式
  config/                    严格 TypeScript 配置
crates/
  xboard-core/               协议装配、订阅过滤与渲染、流量计算、密码算法
  xboard-wasm/               wasm-bindgen 导出与输入边界
scripts/                     构建、初始化、导入、备份、预检和部署
tests/                      真实 workerd / D1 / KV 与浏览器回归
docs/                       API、Schema、兼容性、操作与部署说明
```

## 本地启动

先安装 Node `26.13.1` 和 Bun `1.4.5`。与 CDT 一样，`bun run build` 会准备 Rust stable、WASM target 和 wasm-pack `0.15.1`，按锁文件安装依赖，并完成检查与构建。Rust 仅编译一份 `packages/wasm/generated/xboard_wasm_bg.wasm`，Worker 与浏览器复用相同字节，前后台共用一个静态下载地址：

```sh
bun run build
bun run setup:local
```

通过安全环境注入 `XBOARD_ADMIN_EMAIL` 与 `XBOARD_ADMIN_PASSWORD`，然后：

```sh
bun run admin:create --local
bun run dev
```

无默认账号。管理员密码至少 12 字符、UTF-8 不超过 128 字节。初始化生成随机节点密钥并保留已有 `.dev.vars`。开发地址：用户端 `http://localhost:5173`、管理端 `http://localhost:5173/admin/`、API `http://localhost:8787`。

创建权限组、套餐模板和节点，在用户管理中分配套餐，再生成对应套餐的续费优惠码。码不能首次开通或更换套餐。节点服务、证书、域名和实际代理连接由节点端负责。Xboard 数据导入必须先于创建管理员，工具仅接受业务空库。

完整单 Worker 本地预览可运行 `bun run dev:worker`，用户端 `http://127.0.0.1:8787/`、管理端 `/admin/`、API `/api/*` 均由这个实例处理。

## 构建与验证

```sh
bun run build
bun run test:integration
bunx playwright install chromium
node tests/browser.mjs
bun run test:tooling
bun run preflight --artifacts
```

业务测试使用真实本地 workerd、D1、KV 和编译后的 WASM，覆盖身份、权益竞争、续费码、流量、节点、机器、知识库、首次安装及备份恢复。浏览器测试使用统一 Worker 和实际前端静态产物。测试数据位于临时数据库，邮件投递使用模拟服务。

`build` 包含 Schema 检查、Rust 单元测试、Clippy、TypeScript 类型检查，以及同一个 Worker 的代码、WASM 与合并静态资源构建，最后记录并校验源码与产物摘要。`check:bundle` 只进行 Wrangler dry run。按 [部署说明](docs/deployment.md) 连接 Git 后，发布脚本自动创建或复用 D1、KV，再一次发布 Worker 和静态资源。

## Cloudflare Git 部署

参考 CDT，只部署一个 Worker，连接 Git 的生产分支 `main`，根目录为仓库根目录。无需创建 Pages 项目。

| Cloudflare 设置 | 值                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------- |
| Worker 名称     | `xboard-api`，与两份 Worker 配置一致                                                              |
| Build command   | `bun run build`                                                                                   |
| Deploy command  | `bun run deploy`                                                                                  |
| Preview command | `bun run deploy --dry-run`                                                                        |
| Build variables | `NODE_VERSION=26.13.1`、`BUN_VERSION=1.4.5`、`SKIP_DEPENDENCY_INSTALL=1`、`CLOUDFLARE_ACCOUNT_ID` |
| 部署凭据        | 目标账号可编辑 Workers、D1、KV 的 `CLOUDFLARE_API_TOKEN`，放构建 Secret                           |

自动发现资源并填写 ID、地址和绑定，执行迁移后一次发布 Worker 与两套前端静态资源；已有资源会复用。用户地址为站点根路径，管理地址为同域 `/admin/`。首次部署后，在该 Worker 运行时配置 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD` Secrets，用它们登录管理端完成一次性初始化。没有默认账号，已有管理员不覆盖，后续改密不受初始化 Secret 影响。

具体权限、自定义域名、重试、初始管理员和备份见 [部署文档](docs/deployment.md)。本机 `bun run deploy --dry-run` 只验证产物，不访问云资源。

## 支持范围

| 领域       | 实现                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 身份       | 注册开关、邮箱域白名单、邮箱验证与恢复、Argon2id / 旧 bcrypt、Cookie / Bearer 会话、改密、会话与订阅令牌撤销                                                          |
| 套餐权益   | 管理员分配、修改与撤销；个人额度、权限组、限速、设备数、UTC 重置策略；容量与版本冲突保护                                                                              |
| 优惠码续费 | 批量生成、套餐 / 用户绑定、次数 / 时间限制、预览、原子兑换、幂等与历史                                                                                                |
| 节点       | VLESS、VMess、Shadowsocks（含 SS2022 AES）、Trojan、AnyTLS、Hysteria2、SOCKS5、TUIC 5、Naive、HTTP/HTTPS；支持 Reality                                                |
| 订阅       | Clash/Mihomo、Sing-box、Surge、QX、URI、Loon、Stash、Surfboard、Shadowrocket、Shadowsocks SIP008；过滤、Clash/Stash YAML、Surge INI、Sing-box JSON 模板及原生规则子集 |
| 通信       | V1 UniProxy、V2 HTTP/WebSocket、Tidalab 适配、机器鉴权、合并上报与去重；节点路由/父子别名/时段倍率                                                                    |
| 流量       | WASM 整数倍率、每日统计、五种重置策略、人工重置、续费码重置和不可变历史                                                                                               |
| 用户运营   | 批量创建/封禁、订阅重置、CSV 导出、历史保留归档、用户/节点流量排名                                                                                                    |
| 通知       | 邮箱偏好、固定到期/流量提醒、经用户同意的公告邮件队列                                                                                                                 |
| 客户端应用 | 元数据、平台版本与 HTTPS 下载链接管理；兼容配置接口                                                                                                                   |
| 内容与运维 | 公告、多语言知识库、内容权限、编辑冲突保护、审计、三项后台任务与备份恢复                                                                                              |

协议能力和迁移合同存在明确边界，见 [协议说明](docs/protocols.md) 与 [对齐核查](docs/xboard-alignment.md)。不声称任意上游主题或节点版本可直接替换。WebSocket 已支持心跳驱动同步；工单（含附件）、可编辑邮件模板、快捷邮件登录、Captcha、Telegram、插件和主题管理按当前要求暂不实现；HY1（Hysteria 1）不实现。模板支持受校验的 Clash/Stash YAML/JSON、Surge INI/JSON、Sing-box JSON，以及各自 DNS、策略组及 HTTPS 规则子集；Clash/Sing-box 另支持 TUN 子集；任意扩展字段、服务端远程规则抓取和第三方代理提供器尚未实现。设备数通过节点与在线 IP 协作控制，不能精确识别同 NAT 下的物理设备。

完整认证保留 Argon2id 安全参数，无法保证 Workers Free 的 10ms CPU 预算；部署与容量选择应以实际测量为依据，见 [性能说明](docs/performance.md) 与 [免费额度与容量](docs/free-tier-capacity.md)。

## 文档

- [架构与 WASM 模块](docs/architecture.md)、[数据库对应](docs/database.md)、[API](docs/api.md)
- [分配与续费](docs/managed-service.md)、[操作界面](docs/managed-service-ui.md)
- [注册规则](docs/registration.md)、[身份与邮件](docs/identity.md)、[公告管理](docs/notices.md)
- [权益修改](docs/user-service.md)、[套餐容量](docs/plan-capacity.md)、[流量重置](docs/traffic-reset.md)
- [节点运营](docs/node-operations.md)、[用户运营与通知](docs/user-operations.md)、[WebSocket](docs/node-websocket.md)、[客户端兼容](docs/client-operations.md)
- [节点 V2](docs/node-v2.md)、[机器管理](docs/machines.md)、[节点监控](docs/node-telemetry.md)、[同步间隔](docs/node-intervals.md)
- [短订阅地址](docs/short-subscriptions.md)、[订阅兼容](docs/compatibility.md)、[传输配置](docs/transports.md)、[SIP003](docs/sip003.md)、[XHTTP 高级配置](docs/xhttp-advanced.md)、[XHTTP 与 Reality 协议组合](docs/xhttp-protocols.md)、[ECH 与 VLESS 新加密](docs/advanced-tls.md)、[订阅模板](docs/subscription-templates.md)
- [会话与节点流程](docs/workflows.md)、[不实现的功能范围](docs/retired-support.md)、[后台任务](docs/operations.md)
- [迁移](docs/migration.md)、[部署](docs/deployment.md)、[测试](docs/testing.md)

协议范围为以上十种类型，HTTP 与 HTTPS 通过 TLS 开关区分；Mieru 暂不实现。基础代理配置与客户端边界见 [SOCKS5 与 HTTP/HTTPS](docs/basic-proxies.md)。
