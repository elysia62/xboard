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
node tests/apple-templates.mjs --browser
node tests/short-subscriptions.mjs --browser
bun run preflight --artifacts
```

`bun run build` 会准备工具链、冻结安装依赖，并执行 Schema 检查、Rust 单元测试、Clippy 和完整构建。开发时 `bun run test` 会构建 WASM、检查类型、打包 Worker 并运行 Rust / 业务回归。发布验收用上面的 build 一次流程；不要在验证冻结产物期间编辑源码。单独检查格式：

```sh
bunx prettier --check apps packages scripts tests docs README.md package.json wrangler.jsonc .github
cargo fmt --all -- --check
```

| 套件                           | 核查                                                                                                |
| ------------------------------ | --------------------------------------------------------------------------------------------------- |
| worker                         | 认证、CORS、权益目录、订阅实时权限、流量去重                                                        |
| identity / registration        | 邮箱与密码、验证码原子消费、注册策略并发变化、会话撤销                                              |
| user-admin / capacity          | 分配和撤销、CAS、幂等、容量争抢、审计与回滚                                                         |
| renewal                        | 随机哈希码、一次性明文、次数竞争、绑定 / 时间限制、过期续费、自定义权益保留                         |
| traffic-reset / operations     | UTC 月末闰年、重置幂等、有界任务、租约、故障隔离                                                    |
| workflows                      | 会话上限、节点心跳与 ETag                                                                           |
| node-ingestion-budget          | 真实 D1 meta 与执行计划、主键批量查询、快照保留/缩扩/撤权/空集、零流量身份、失败回滚及竞争          |
| cache-budget                   | 真实 KV 操作计数、24 小时 TTL、默认/过滤订阅、权限/版本/304 与 KV 故障                              |
| node-intervals                 | 间隔范围、权限、旧编辑器、导入、ETag、V1/V2/机器/WebSocket 与移动端配置                             |
| xboard-compat                  | 登录合同、多语言知识库、隐藏正文搜索隔离、凭据权限、Unicode 搜索、编号不复用与编辑冲突              |
| protocols / extended-protocols | 协议参数、导出能力、首次安装协议约束和失败事务整体回滚                                              |
| node-v2 / machines             | 两种身份、原子合并报告、跨版本去重、轮换与重绑定、分钟负载                                          |
| bootstrap-admin                | 首次管理员并发、改密、封禁、已有账号保护、事务回滚                                                  |
| templates                      | Rust 模板验证、规则/策略组、版本冲突、缓存更新、客户端配置及页面操作                                |
| node-telemetry                 | 状态独立时效、连接授权、数字边界、分页、敏感字段隔离和生产 CSP 页面                                 |
| node-operations                | 有序路由、父子继承、UTC 倍率、100 节点整批冲突回滚、复制、归档和移动端                              |
| user-operations                | 批量用户、CSV、通知偏好、提醒去重、模拟服务商重试和页面操作                                         |
| node-websocket                 | 真实 WebSocket 握手、快照、设备、流量重试、凭据撤销及机器解绑                                       |
| websocket-settings-budget      | 多节点同步共用一次 D1/KV 设置读取、下一轮修改生效、空机器及非配置消息零设置读取                     |
| notices                        | 版本冲突、原子排序、软删除、图片/标签、按用户版本确认弹窗、撤回及页面隐藏时取消请求                 |
| sip003 / sip003-contracts      | WS/WSS 下发及订阅、五种 SS cipher、缓存失效、81 项 TS/WASM 边界一致性                               |
| client-operations              | 四种新订阅格式、旧 Tidalab 适配、304 心跳、自有客户端配置与页面                                     |
| retired-support                | 全新安装无工单/附件/邮件模板表及字段、旧路径404、固定邮件不读旧模板和双端无入口                     |
| transports                     | HTTPUpgrade / XHTTP / WS early-data 的参数、能力判断、节点下发与浏览器                              |
| xhttp-advanced                 | extra 严格校验、下载独立语义、导入、父子传播、ETag/缓存与浏览器 WASM                                |
| template-native                | YAML 深度/重复键/锚点拒绝、DNS/TUN 引用、两端 WASM 和真实客户端检查                                 |
| apple-templates                | Surge INI / Stash YAML、能力与权限过滤、空组回退、缓存、语法切换保留草稿及两端预览                  |
| cloud-deploy                   | 无云副作用的 dry run、资源复用、创建响应丢失、分支保护、部分失败重试                                |
| site-origin                    | 自动站点地址、并发域名隔离、跨域 Cookie 拒绝、显式域名优先                                          |
| import                         | 离线导入、单位、密码、有序路由、父子线路、UTC 时段与 AnyTLS / Naive / SOCKS5 / HTTP、空库及事务保护 |
| noncommercial                  | 全新安装无商业表和废字段、输入不能启用商业业务、原路径404、人工分配与续费约束                       |
| tooling / tooling-runtime      | 构建失败保留产物、冻结发布、单 Worker 与真实 Static Assets 路由、真实 D1 export/restore             |
| build-entry                    | 真实 Bun 包命令、工具链准备、冻结安装、失败中止、不递归且不部署                                     |
| browser                        | 注册、分配、订阅 WASM、兑换、失败重试、批次恢复、知识库、账户、移动端布局                           |

`bun run test:sip008` 验证 SIP008 JSON、线路 UUID、共享 WASM 的两种宿主入口、权限、过滤与实时用量/ETag；现有 `test:sip003-browser` 同时覆盖 SIP008 格式选择、预览和 JSON 下载，见 [执行记录](sip008-verification.md)。

官方客户端和本机通信验证：

```sh
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo bun run test:clients
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo bun run test:loopback
```

回环测试仅连接本机，当前范围为十种协议及 HTTPUpgrade、WebSocket Early Data、XHTTP 的允许组合。当前结果见 [单一 WASM 与协议范围](shared-wasm.md)。本地 CPU 微基准不能代替 Cloudflare CPU 测量。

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

SOCKS5 与 HTTP/HTTPS 使用 `test:basic-proxies`、`test:basic-proxies-contracts`、`test:basic-proxies-browser` 和 `test:basic-proxies-clients`。前两项纳入业务回归；后两项需监听本机端口，分别验证表单/预览与真实客户端通信。支持范围见 [基础代理](basic-proxies.md)。`test:wasm` 校验单一产物及静态引用，并分别初始化同步和异步宿主检查十种协议输出一致。

节点总流量配额使用 `test:node-quota` / `test:node-quota-browser`，覆盖原始字节边界、父子线路同步隐藏与恢复、配额与倍率分离、缓存/ETag 更新、幂等重试、事务回滚、复制与移动端编辑；API 套件纳入 `test:integration`。

`bun run test:traffic-core` 直接验证真实共享 WASM 的整批计费、UTC 边界、500 用户上限和 BigInt 对照；`bun run test:traffic-ingestion` 检查接入后的原子账本与协议适配。两者均已加入集成入口，WebSocket 非法流量用例纳入既有 suite。本轮环境限制与执行记录见 [流量核心重写](traffic-core.md)。

流量明细保留使用 `bun run test:traffic-retention`，检查有界索引删除、失败回滚、日汇总与用量不变、清理后并发旧报告重试与冲突。Hy2 跳跃使用 `test:hysteria2-hopping` 和 `test:hysteria2-hopping-contracts`，检查端口范围、间隔、导入及各格式能力边界；两者均加入集成入口，执行边界见各功能文档。

## 通用多路复用

`bun run test:multiplex-contracts` 核对 TypeScript / WASM 输入与客户端输出；`bun run test:multiplex` 使用真实 Worker 检查 V1/V2 下发、订阅权限、父子线路、ETag 和缓存。两套已加入 `test:integration`。`test:import` 和 `test:clients` 同时覆盖导入及客户端配置。SS2022 ChaCha20 继续拒绝，原因见 [身份链限制](ss2022-chacha20.md)；通用多路复用及离线验证边界见 [说明](multiplex.md)。

## 节点高级配置

`bun run test:node-config-contracts` 检查原生配置边界、标签引用、链路循环、参数资源上限和证书模式；`bun run test:node-config` 检查 V1/V2 下发、权限隔离、父子继承、复制、清空及 ETag。两套已加入 `test:integration`，导入用例也纳入 `test:import`；`test:node-config-browser` 验证草稿锁定、取消与清空、移动端编辑和错误内容隔离，并纳入 CI。配置的实际内核解析、证书签发与热更新需节点侧验收，详见 [节点高级配置](node-custom-config.md)。

本轮 Surge/Stash 模板：75 项 Rust 测试、Clippy、TypeScript、完整构建、Schema 与产物预检通过。单一 WASM 一致性检查通过；模板原有两套、新增 apple-templates 和 client-operations 使用真实编译 Worker/WASM + Node SQLite/Map 离线适配器通过。此环境无法监听端口，真实 workerd/D1/KV、浏览器和 Surge/Stash 终端尚未运行，CI 已增加对应浏览器入口。

短订阅专项在默认 s 和自定义 feed 前缀下通过离线 Worker/WASM/SQLite/静态文件回归，原有 Worker 鉴权及知识库回归通过；14 组发布工具隔离场景、8 组模拟云部署场景通过，无云端写入。真实运行时/浏览器保留 CI 入口，当前环境未执行。

知识库复核补充 Unicode 搜索一致性、受限内容隔离、删除编号不复用和旧编辑请求保护。类型检查、构建与 Schema/产物预检通过；接口及短订阅使用编译后的 Worker、实际 WASM 与 Node SQLite/Map 离线回归通过。14 组工具测试及完整 Schema 的 SQLite 导出/规范化/恢复验证通过：删除编号 9001 后恢复，新文章编号为 9002。真实 D1 备份恢复套件已增加相同断言；本环境未执行真实 workerd 和浏览器验收。
