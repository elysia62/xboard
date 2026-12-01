# 架构与模块

Bun Workspaces 和 Cargo Workspace 组成 monorepo。两个 React SPA 分别开发，与 API、Cron 共同部署到唯一一个 Worker：用户应用 `/`，管理应用 `/admin/`，API `/api/*`。两套静态资源合并至 `apps/web/dist`，由这个 Worker 的 Static Assets 绑定提供。Cookie 是同域共享的 HttpOnly 会话，订阅客户端与节点也使用同一站点的 API 路径。

```mermaid
flowchart LR
  User[用户 /] --> Worker[唯一 Cloudflare Worker]
  Admin[管理 /admin/] --> Worker
  Client[订阅客户端和节点 /api/*] --> Worker
  Worker --> Assets[Static Assets 两套前端]
  Worker --> API[TypeScript API + Rust WASM]
  API --> D1[(D1)]
  API --> KV[(KV)]
  Cron[Cron] --> Worker
```

API 实际运行在 workerd，Bun 负责工具链。Rust 编译到 `wasm32-unknown-unknown`，不依赖 WASI、文件系统或线程。TypeScript 开启 strict、noUncheckedIndexedAccess 和 exactOptionalPropertyTypes；Zod 使用 jitless，兼容 Workers 与严格 CSP。

| 模块                                             | 职责                                                   |
| ------------------------------------------------ | ------------------------------------------------------ |
| auth / registration / mail                       | 注册策略、密码、会话、邮箱挑战、固定邮件和持久 outbox  |
| catalog / capacity / user-admin                  | 套餐模板、有效人数容量、用户权益变更与审计             |
| renewal                                          | 哈希续费码、生成批次、使用限制、原子兑换               |
| subscriptions / templates                        | 实时权益校验、版本缓存、公共节点投影、Rust 渲染        |
| node-agent / node-v2 / machines / node-telemetry | V1/V2 鉴权、配置和用户下发、流量与在线统计、机器负载   |
| community / knowledge / knowledge-admin          | 公告、多语言知识库和编辑版本保护                       |
| admin / operations-admin                         | 资源管理、配置、概览、任务恢复与审计                   |
| node-admin / node-websocket / node-legacy        | 节点运营、心跳同步、旧 Tidalab 适配                    |
| user-operations / notifications / app-config     | 账户运营、通知队列、客户端元数据                       |
| jobs                                             | traffic_reset、cleanup、mail，租约、失败隔离和执行记录 |

没有邀请、购买、支付及商业模式模块。单个模块化 API Worker 减少 Worker 间调用。D1 参数化 SQL 和事务触发器保持跨请求状态转换一致。

## Rust WASM

| 模块                                         | 输入 / 输出                                               | 执行端  |
| -------------------------------------------- | --------------------------------------------------------- | ------- |
| model                                        | 节点、传输、TLS 与订阅模型                                | 两端    |
| subscription                                 | 节点 → 十种订阅格式、能力过滤                             | 两端    |
| template / template_input / template_network | YAML/JSON 规范化、策略组 DAG、规则、DNS/TUN、授权节点组装 | 两端    |
| protocol                                     | SS2022 格式与兼容密钥派生                                 | 两端    |
| traffic                                      | 整批报告校验、UTC 分时倍率、定点计费、排序与幂等标识      | Workers |
| crypto                                       | Argon2id、bcrypt 验证、通用 HMAC                          | Workers |
| xboard-wasm                                  | wasm-bindgen、大小限制、错误边界                          | 两端    |

浏览器不启用 server feature，不包含密码处理导出；预览由 Web Worker 异步执行。Workers isolate 初始化一次 WASM 并复用。随机盐 / token 与 Reality X25519 密钥由宿主 Web Crypto 处理。

### 能否把整个项目做成一个 WASM

可以将后端路由和业务逻辑逐步改写为 Rust 并编译为服务器 WASM；Cloudflare 支持 Rust Worker 通过绑定调用宿主 API。不过 `.wasm` 仍需宿主入口和 JS 绑定来接收请求、运行定时任务、访问 D1/KV，数据库状态与 Secret 也不属于 WASM 文件。现有 React 前端则需要 HTML、CSS、JavaScript 和浏览器端 WASM；把静态文件嵌入服务器二进制只改变打包方式，不会让浏览器界面也在服务器 WASM 中运行。

本项目已经是一次部署、一个 Worker 版本。继续使用 TypeScript 管接口与存储、Rust 管共享计算和协议格式，能让浏览器与服务端复用相同校验与生成逻辑。两端分别构建 WASM，保留服务端密码处理与浏览器预览的边界。只有后端迁移带来的维护收益明确、且测量过启动时间、WASM 大小和跨边界调用开销后，再扩大 Rust 范围；不能仅凭“全部 WASM”推定更快或更省资源。

相关平台边界见 [Cloudflare WebAssembly](https://developers.cloudflare.com/workers/runtime-apis/webassembly/) 和 [Static Assets](https://developers.cloudflare.com/workers/static-assets/)。SIP008 由两端共享的 Rust 渲染器生成。后端重写已将流量报告准备整体迁入服务器 WASM，删除 TS 重复计费/分时算法和旧的逐计数 WASM 导出，详见 [流量核心重写](traffic-core.md)。

## 事务

手工分配以 request_id 唯一、config_version 比较更新，SQL 内生成当前前后快照，检查有效套餐人数并写不可变历史。保留用量时不把应用层读取的旧值覆盖回去。

续费先预览，再通过单条 INSERT SELECT 和触发器同时检查权益版本、套餐、绑定、有效时间和次数，延长期限、处理用量、消费次数、记录审计。重复请求返回原结果。

节点上报先验证节点或机器权限，再通过一次 `prepare_traffic_report` WASM 调用完成最多 500 个用户的校验、UTC 分时倍率、定点计费、排序与原始报告标识。TypeScript 保留外部协议适配、鉴权和 I/O，D1 同事务写批次、流量事件、每日统计和在线快照。稳定 X-Report-Id 支持重试去重；无编号只能按独立增量处理。

## 前端与构建

用户端包含权益、兑换、订阅、流量、安全、公告和指南；管理端包含用户、套餐、分组、续费码、节点、监控、机器、订阅模板、内容、配置与运维。共享 UI 和 API SDK 统一错误、取消、会话失效处理。

完整构建冻结统一 Worker / WASM 与两套静态资源，并记录源码和产物摘要。发布前离线预检，数据库迁移与 Worker 发布是两个云端操作。未发布项目使用两份首次安装基线：0001_schema.sql 定义现行业务表和索引，0002_invariants.sql 定义事务约束；不再创建购买、支付、邀请、工单和邮件模板的历史表；见 [数据库](database.md) 和 [部署](deployment.md)。

Cloudflare Git Builds 沿用 CDT 的单 Worker 发布方式，通过一个部署入口创建或复用 D1 / KV。正式发布先冻结并校验 Worker 代码与静态资源，迁移后执行一次带 assets 配置的 Worker 发布。没有额外 Pages 项目或 API service binding。首个管理员由这个 Worker 的运行时 Secret 一次性写入 D1。

Static Assets 采用已有文件优先策略；API、健康检查和 `/admin` 规范跳转走 Worker。静态服务关闭自动 HTML / SPA 回退，Worker 为前后台深链选择对应入口，缺失资源保持 404；不会让 API 404 变成前端 HTML。

ECH 公开配置的二进制解析与规范化由通用 Rust 模块实现；私钥生成、X25519 配对检查仅编译进服务器 WASM，随机性来自宿主 Web Crypto。VLESS 公开加密参数进入订阅模型，服务端解密私钥独立保留。双方握手与实际代理流量仍由节点内核处理，Worker 只管理和校验配置。
