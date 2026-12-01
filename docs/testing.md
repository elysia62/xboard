# 验证流程

业务测试使用编译后的真实 Worker / WASM、Miniflare workerd、D1 和 KV。每套创建临时数据，禁止真实邮件外发；浏览器测试运行统一 Worker 与实际合并静态产物，使用同一 origin 的 `/` 和 `/admin/`。工具测试使用隔离副本与临时本地状态，不触碰开发数据库。

```sh
bun run build
bun run test:integration
bun run test:tooling
bunx playwright install chromium
node tests/browser.mjs
node tests/machines.mjs --browser
node tests/templates.mjs --browser
node tests/node-telemetry.mjs --browser
node tests/node-operations.mjs --browser
node tests/node-traffic.mjs --browser
node tests/node-quota.mjs --browser
node tests/node-intervals.mjs --browser
node tests/notices.mjs --browser
node tests/sip003-browser.mjs
node tests/user-operations.mjs --browser
node tests/client-operations.mjs --browser
node tests/retired-support.mjs --browser
node tests/transports.mjs --browser
node tests/advanced-tls-browser.mjs
node tests/xhttp-advanced-browser.mjs
node tests/xhttp-protocols-browser.mjs
node tests/template-native.mjs --browser
bun run preflight --artifacts
```

`bun run build` 会准备工具链、冻结安装依赖，并执行 Schema 检查、Rust 单元测试、Clippy 和完整构建。开发时 `bun run test` 会构建 WASM、检查类型、打包 Worker 并运行 Rust / 业务回归。发布验收用上面的 build 一次流程；不要在验证冻结产物期间编辑源码。单独检查格式：

```sh
bunx prettier --check apps packages scripts tests docs README.md package.json wrangler.jsonc .github
cargo fmt --all -- --check
```

| 套件                           | 核查                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| worker                         | 认证、CORS、权益目录、订阅实时权限、流量去重                                               |
| identity / registration        | 邮箱与密码、验证码原子消费、注册策略并发变化、会话撤销                                     |
| user-admin / capacity          | 分配和撤销、CAS、幂等、容量争抢、审计与回滚                                                |
| renewal                        | 随机哈希码、一次性明文、次数竞争、绑定 / 时间限制、过期续费、自定义权益保留                |
| traffic-reset / operations     | UTC 月末闰年、重置幂等、有界任务、租约、故障隔离                                           |
| workflows                      | 会话上限、节点心跳与 ETag                                                                  |
| node-ingestion-budget          | 真实 D1 meta 与执行计划、主键批量查询、快照保留/缩扩/撤权/空集、零流量身份、失败回滚及竞争 |
| cache-budget                   | 真实 KV 操作计数、24 小时 TTL、默认/过滤订阅、权限/版本/304 与 KV 故障                     |
| node-intervals                 | 间隔范围、权限、旧编辑器、导入、ETag、V1/V2/机器/WebSocket 与移动端配置                    |
| xboard-compat                  | 登录合同、多语言知识库、隐藏正文搜索隔离、凭据权限、编辑冲突                               |
| protocols / extended-protocols | 协议参数、导出能力、首次安装协议约束和失败事务整体回滚                                     |
| node-v2 / machines             | 两种身份、原子合并报告、跨版本去重、轮换与重绑定、分钟负载                                 |
| bootstrap-admin                | 首次管理员并发、改密、封禁、已有账号保护、事务回滚                                         |
| templates                      | Rust 模板验证、规则/策略组、版本冲突、缓存更新、客户端配置及页面操作                       |
| node-telemetry                 | 状态独立时效、连接授权、数字边界、分页、敏感字段隔离和生产 CSP 页面                        |
| node-operations                | 有序路由、父子继承、UTC 倍率、100 节点整批冲突回滚、复制、归档和移动端                     |
| user-operations                | 批量用户、CSV、通知偏好、提醒去重、模拟服务商重试和页面操作                                |
| node-websocket                 | 真实 WebSocket 握手、快照、设备、流量重试、凭据撤销及机器解绑                              |
| websocket-settings-budget      | 多节点同步共用一次 D1/KV 设置读取、下一轮修改生效、空机器及非配置消息零设置读取            |
| notices                        | 版本冲突、原子排序、软删除、图片/标签、按用户版本确认弹窗、撤回及页面隐藏时取消请求        |
| sip003 / sip003-contracts      | WS/WSS 下发及订阅、五种 SS cipher、缓存失效、81 项 TS/WASM 边界一致性                      |
| client-operations              | 四种新订阅格式、旧 Tidalab 适配、304 心跳、自有客户端配置与页面                            |
| retired-support                | 全新安装无工单/附件/邮件模板表及字段、旧路径404、固定邮件不读旧模板和双端无入口            |
| transports                     | HTTPUpgrade / XHTTP / WS early-data 的参数、能力判断、节点下发与浏览器                     |
| xhttp-advanced                 | extra 严格校验、下载独立语义、导入、父子传播、ETag/缓存与浏览器 WASM                       |
| template-native                | YAML 深度/重复键/锚点拒绝、DNS/TUN 引用、两端 WASM 和真实客户端检查                        |
| cloud-deploy                   | 无云副作用的 dry run、资源复用、创建响应丢失、分支保护、部分失败重试                       |
| import                         | 离线导入、单位、密码、有序路由、父子线路、UTC 时段与 AnyTLS/Naive、空库及事务保护          |
| noncommercial                  | 全新安装无商业表和废字段、输入不能启用商业业务、原路径404、人工分配与续费约束              |
| tooling / tooling-runtime      | 构建失败保留产物、冻结发布、单 Worker 与真实 Static Assets 路由、真实 D1 export/restore    |
| build-entry                    | 真实 Bun 包命令、工具链准备、冻结安装、失败中止、不递归且不部署                            |
| browser                        | 注册、分配、订阅 WASM、兑换、失败重试、批次恢复、知识库、账户、移动端布局                  |

`bun run test:sip008` 验证 SIP008 JSON、线路 UUID、浏览器/服务器 WASM、权限、过滤与实时用量/ETag；现有 `test:sip003-browser` 同时覆盖 SIP008 格式选择、预览和 JSON 下载，见 [执行记录](sip008-verification.md)。

官方客户端和本机通信验证：

```sh
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo bun run test:clients
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo bun run test:loopback
```

回环测试仅连接本机，覆盖 43 组通信，包括 AnyTLS、Naive、HTTPUpgrade、WebSocket Early Data 及四种 XHTTP 模式（TLS / 无 TLS）。Naive 仅验证 TCP，其余包含 TCP / UDP；客户端版本及限制见 [协议说明](protocols.md) 和 [传输兼容](transports.md)。本地 CPU 微基准 `node tests/performance.mjs` 不能代替 Cloudflare CPU 测量。

实际验收从临时 Cloudflare 资源开始，检查邮件域、配置绑定、注册和人工分配，再连接一台真实节点核对订阅、限速、上报与重试、续费、重置和封禁。当前自动化不能证明所有 Xboard-Node / XrayR 版本或公网链路已联调。

单 Worker 回归还覆盖后台前缀导航、带查询参数的深链刷新、浏览器后退与新标签页、两端 WASM 资源、缺资源 404、普通用户无后台权限，以及同一浏览器上下文的登录/退出同步。所有浏览器请求均经过实际编译的统一 Worker；静态路径、API 路由优先级与重定向另以真实 Wrangler Worker + Static Assets 本地运行验证，不以两个独立 Vite 站点代替生产结构。

新增运营回归包括四类服务端路由、父子继承与归档、倍率去重、批量 CAS 回滚、用户生成/归档/CSV、通知偏好及模拟邮件、真实 WebSocket 通道、自有客户端配置与专用订阅格式。单独执行 `bun run test:node-operations`、`test:user-operations`、`test:websocket`、`test:client-operations`。

高级 TLS 使用 `bun run test:advanced-tls` 验证 ECH 生成、独立 X25519 推导、公私钥配对、VLESS 六种组合、权限/缓存隔离与错误输入无写入；浏览器测试覆盖草稿生成失败重试、保存、两端 WASM 预览和私钥投影。原生客户端与本机链路验证见 [高级 TLS](advanced-tls.md)。

XHTTP 高级参数使用 `bun run test:xhttp-advanced` 与 `test:xhttp-advanced-browser`；官方 Xray/Mihomo 的配置和本机通信验证使用 `XRAY_BIN=/path/to/xray MIHOMO_BIN=/path/to/mihomo bun run test:xhttp-advanced-clients`。这些测试单独核对高级参数和下载端点，并不代表所有节点程序已支持新字段，详见 [XHTTP 高级配置](xhttp-advanced.md)。

`bun run test:xhttp-contracts` 用 256 个边界样本比较生产 TypeScript 校验和真实 Rust WASM 的接受/拒绝及 URI 规范化结果，覆盖范围、保留请求头、Unicode、下载 TLS 和 HTTP 版本约束；已纳入 `test:integration`。

节点机器配置复用测试 `bun run test:websocket-settings-budget` 包装真实编译 Worker 的 D1/KV 绑定，统计两节点和 32 节点同步的间隔读取，并检查下一轮配置更新、空机器、非配置消息和权限撤销；只统计设置 I/O，不把它当成总请求 CPU 或全部 D1 成本。

公告管理运行 `bun run test:notices` / `test:notices-browser`，覆盖首次安装默认值、排序、显隐、软删除、冲突、图片/标签、弹窗按用户版本确认、隐藏/删除撤回、异步取消和邮件任务独立性。Shadowsocks v2ray-plugin 的 API、TS/Rust 合同、浏览器及官方客户端运行分别使用 `test:sip003`、`test:sip003-contracts`、`test:sip003-browser` 和 `test:sip003-clients`；支持范围见 [SIP003](sip003.md)。

节点原始流量计数和重置使用 `test:node-traffic` / `test:node-traffic-browser`，检查批次去重、倍率独立、并发边界、原子回滚、别名及副本行为。XHTTP 新协议组合使用 `test:xhttp-protocols`、`test:xhttp-protocols-contracts`、`test:xhttp-protocols-clients` 和 `test:xhttp-protocols-browser`。

配额计数套件默认把本次结果写到 `build/verification-logs/current/`，可用 `XBOARD_VERIFICATION_DIR` 指定本次验收目录；避免重新运行时覆盖已有轮次的证据文件。

SOCKS5、HTTP/HTTPS 与 Mieru 使用 `test:proxy-protocols`、`test:proxy-protocols-contracts`、`test:proxy-protocols-browser` 和 `test:proxy-protocols-clients`。前两项纳入统一业务回归；浏览器套件验证三协议配置、错误编码、协议切换清理及用户筛选与双端预览一致。真实官方客户端通信仅使用本机临时节点，支持范围见 [基础代理协议](proxy-protocols.md)。

节点总流量配额使用 `test:node-quota` / `test:node-quota-browser`，覆盖原始字节边界、父子线路同步隐藏与恢复、配额与倍率分离、缓存/ETag 更新、幂等重试、事务回滚、复制与移动端编辑；API 套件纳入 `test:integration`。

`bun run test:traffic-core` 直接验证真实服务器 WASM 的整批计费、UTC 边界、500 用户上限和 BigInt 对照；`bun run test:traffic-ingestion` 检查接入后的原子账本与协议适配。两者均已加入集成入口，WebSocket 非法流量用例纳入既有 suite。本轮环境限制与执行记录见 [流量核心重写](traffic-core.md)。
