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

应用、共享包、工具脚本和测试源文件统一使用 TypeScript，纯计算核心使用 Rust。`bun run check:source` 阻止在这些维护目录新增手写 `.js`、`.mjs` 或 `.cjs`，并纳入 `typecheck` 与构建。82 个原 `.mjs` 测试已迁入严格类型检查；生成的前端资源、Worker bundle 和 wasm-bindgen 胶水属于运行产物，不纳入手写源码。测试和脚本迁移不会减少线上 Worker 请求或 D1 读写，容量仍以实际业务计量为准。

| 模块                                             | 职责                                                 |
| ------------------------------------------------ | ---------------------------------------------------- |
| auth / registration                              | 注册策略、密码和会话                                 |
| catalog / capacity / user-admin                  | 套餐模板、有效人数容量、用户权益变更与审计           |
| renewal                                          | 哈希续费码、生成批次、使用限制、原子兑换             |
| subscriptions / templates                        | 实时权益校验、版本缓存、公共节点投影、Rust 渲染      |
| node-agent / node-v2 / machines / node-telemetry | V1/V2 鉴权、配置和用户下发、流量与在线统计、机器负载 |
| community / knowledge / knowledge-admin          | 公告、多语言知识库和编辑版本保护                     |
| admin / operations-admin                         | 资源管理、配置、概览、任务恢复与审计                 |
| node-admin / node-websocket / node-legacy        | 节点运营、心跳同步、旧 Tidalab 适配                  |
| user-operations / app-config                     | 账户运营、客户端元数据                               |
| jobs                                             | traffic_reset、cleanup，租约、失败隔离和执行记录     |

没有邀请、购买、支付及商业模式模块。单个模块化 API Worker 减少 Worker 间调用。D1 参数化 SQL 和事务触发器保持跨请求状态转换一致。

## Rust WASM

| 模块                                                                           | 输入 / 输出                                                  | 执行端  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------ | ------- |
| model                                                                          | 节点、传输、TLS 与订阅模型                                   | 两端    |
| subscription                                                                   | 节点 → 十种订阅格式、能力过滤                                | 两端    |
| template / template_input / template_network / template_surge / template_stash | YAML/JSON/INI 规范化、策略组 DAG、原生规则/DNS、授权节点组装 | 两端    |
| protocol                                                                       | SS2022 格式与兼容密钥派生                                    | 两端    |
| traffic                                                                        | 整批报告校验、UTC 分时倍率、定点计费、排序与幂等标识         | Workers |
| crypto                                                                         | Argon2id、bcrypt 验证、通用 HMAC                             | Workers |
| xboard-wasm                                                                    | wasm-bindgen、大小限制、错误边界                             | 两端    |

Rust 只构建一个模块，所有纯计算导出共存；浏览器与 Worker 适配器引用同一生成目录，不再使用 server feature 分叉。前后台的 Web Worker 异步加载同一个 `/assets/xboard_wasm_bg-<hash>.wasm`；API isolate 从相同字节的预编译模块同步初始化并复用。随机盐 / token 与 Reality X25519 密钥由宿主 Web Crypto 处理。密码算法和密钥算法的代码可以公开，真实用户凭据、节点私钥、D1/KV 绑定与授权仍由 API 管理，不写入 WASM。

### 单一 WASM 产物

`build:wasm` 仅执行一次 wasm-pack，产物位于 `packages/wasm/generated/`。管理端预览读取 `/admin/assets/…wasm`，用户端使用 Worker 返回的订阅。静态构建和 Worker dry run 分别校验各自打包的 WASM 与共享产物逐字节一致。

HTML、CSS、前端 JavaScript 和 Worker 的请求/存储适配器仍分别承担宿主职责。这里的“一个 WASM”指取消原来的浏览器/服务器两次编译，而非将数据库状态或整个网站封装进一个文件。构建与验证见 [单一 WASM 与协议范围](shared-wasm.md)，平台边界见 [Cloudflare WebAssembly](https://developers.cloudflare.com/workers/runtime-apis/webassembly/) 和 [Static Assets](https://developers.cloudflare.com/workers/static-assets/)。

## 事务

手工分配以 request_id 唯一、config_version 比较更新，SQL 内生成当前前后快照，检查有效套餐人数并写不可变历史。保留用量时不把应用层读取的旧值覆盖回去。

续费先预览，再通过单条 INSERT SELECT 和触发器同时检查权益版本、套餐、绑定、有效时间和次数，延长期限、处理用量、消费次数、记录审计。重复请求返回原结果。

节点上报先验证节点或机器权限，再通过一次 `prepare_traffic_report` WASM 调用完成最多 500 个用户的校验、UTC 分时倍率、定点计费、排序与原始报告标识。TypeScript 保留外部协议适配、鉴权和 I/O，D1 同事务写批次、流量事件、每日统计和在线快照。稳定 X-Report-Id 支持重试去重；无编号只能按独立增量处理。

## 前端与构建

用户端包含权益、兑换、订阅、流量、安全、公告和指南；管理端包含用户、套餐、分组、续费码、节点、监控、机器、订阅模板、内容、配置与运维。共享 UI 和 API SDK 统一错误、取消、会话失效处理。

完整构建冻结统一 Worker / WASM 与两套静态资源，并记录源码和产物摘要。发布前离线预检，数据库迁移与 Worker 发布是两个云端操作。首次安装由 Wrangler 执行单个 `0001_schema.sql`，一次建立现行业务的表、索引、视图与事务约束。见 [数据库](database.md) 和 [部署](../README.md#cloudflare-部署)。

Cloudflare Git Builds 沿用 CDT 的单 Worker 发布方式，通过一个部署入口创建或复用 D1 / KV。正式发布先冻结并校验 Worker 代码与静态资源，迁移后执行一次带 assets 配置的 Worker 发布。没有额外 Pages 项目或 API service binding。首个管理员由这个 Worker 的运行时 Secret 一次性写入 D1。

Static Assets 采用已有文件优先策略；API、短订阅和 `/admin` 规范跳转走 Worker。静态服务关闭自动 HTML / SPA 回退，Worker 为前后台深链选择对应入口，缺失资源保持 404；不会让 API 404 变成前端 HTML。

ECH 公开配置的二进制解析与规范化由通用 Rust 模块实现；私钥生成、X25519 配对检查也属于共享 WASM 的纯函数，实际调用和真实私钥访问由 API 授权，随机性来自宿主 Web Crypto。VLESS 公开加密参数进入订阅模型，服务端解密私钥独立保留。双方握手与实际代理流量仍由节点内核处理，Worker 只管理和校验配置。
