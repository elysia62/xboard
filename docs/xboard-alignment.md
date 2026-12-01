# Xboard 对齐核查

2026-12-01 再次联网核对仓库默认分支，最新 `master` 为 [cedar2025/Xboard @ d826a3b](https://github.com/cedar2025/Xboard/tree/d826a3b32f73bde24acce2a3ab033c6538ce121d)，与前轮参考相同。目标为当前上游，不承担旧版 Xboard/旧客户端降级；核对记录见 [upstream-reference.json](upstream-reference.json)。同名路径不代表所有输入、返回值与客户端组合都完全相同。

当前核心业务已有较广覆盖；已增加可配置短订阅地址，见 [短订阅](short-subscriptions.md)。Surge INI/JSON 与 Stash YAML/JSON 自定义模板已接通，仍仅支持明确字段子集且待终端验收，见 [订阅模板](subscription-templates.md)。节点自定义出站、原生路由与证书配置已接通受约束的参数链路，内核原生参数和证书生命周期仍需节点验收，见 [节点高级配置](node-custom-config.md)。通用 multiplex/Brutal 已覆盖 VMess、VLESS、Trojan 的 Mihomo/Sing-box 链路，见 [多路复用边界](multiplex.md)。SS2022 ChaCha20 因现有多用户身份链不支持而继续拒绝，见 [实现依据](ss2022-chacha20.md)。详见 [2026-12-01 源码对齐复核](alignment-audit-2026-12-01.md)。节点总流量配额已补齐：后台设置上限、父子共享、原始用量过滤、重置恢复和缓存边界失效贯通，见 [节点运营](node-operations.md)。SIP008 已补齐持久 UUID、经典 AEAD 与 SIP003、实时用量和 ETag，见 [SIP008](sip008.md)。Hy2 公网端口范围和跳跃间隔也已贯通表单、导入和支持格式的订阅，见 [Hy2 跳跃](hysteria2-hopping.md)。下文的历史业务与客户端测试记录没有在当前产物完整重跑。

当前协议仅保留 VLESS、VMess、Shadowsocks（含 SS2022 AES）、Trojan、AnyTLS、Hysteria2、SOCKS5、TUIC 5、Naive、HTTP/HTTPS；Mieru 与 HY1 暂不实现。用户指定不实现邀请、购买、订单、钱包和支付；快捷邮件登录、Captcha、Telegram、面板插件与主题管理、工单及可编辑邮件模板暂不实现。现有注册邮箱验证、密码找回和固定提醒保留。项目尚未发布、没有现存用户，数据库已整理为两份首次安装基线，不再创建被排除业务的表、字段和冻结触发器，也不维护内部开发版本的升级链。

UI 按固定的默认用户主题与管理端产物继续对齐：独立节点列表、公告轮播、知识库详情抽屉和 Markdown 编辑/阅读、个人中心纵向表单、管理端紧凑操作与手机字段卡片。当前仍不等同逐像素复刻：用户节点在线状态/倍率尚未投影到列表，管理表格的拖拽排序、列显隐等交互也未全部实现；本轮类型检查、前端构建与无浏览器 UI 测试通过，实际浏览器视觉验收受运行环境限制。

## 已实现范围

| 领域       | 当前实现                                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 账户与权益 | 注册策略、密码/会话、封禁；管理员分配套餐、额度、组、限速、设备数和重置策略；容量、版本与幂等保护                                                                                                                   |
| 用户运营   | 批量创建普通用户、批量封禁/解封、代用户重置订阅、CSV 分页导出、保留历史的不可恢复归档；初始密码仅首次响应显示                                                                                                       |
| 续费       | 同套餐优惠码预览与原子兑换、批量码、次数/时间/用户约束、历史与重试去重                                                                                                                                              |
| 节点运营   | 十类核心协议、Reality、服务端 block/direct/dns/proxy 路由、单层父子线路别名、UTC 时段倍率、复制/批量启停/显隐/排序/归档；套餐和分组删除引用保护                                                                     |
| 订阅       | Clash/Mihomo、Sing-box、Surge、Quantumult X、URI、Loon、Stash、Surfboard、Shadowrocket、Shadowsocks SIP008；过滤和能力判断；Clash/Stash YAML/JSON、Surge INI/JSON、Sing-box JSON 模板，及各自 DNS、策略组和规则子集 |
| 节点通信   | V1 UniProxy、V2 HTTP、机器鉴权、合并上报、ETag、流量报告去重、WebSocket 配置/用户/设备同步；Tidalab SS/Trojan 基础适配                                                                                              |
| 统计监控   | 每日流量、用户/节点日期区间排名、节点状态与在线连接、机器分钟负载历史                                                                                                                                               |
| 通知       | 到期 24 小时提醒、流量 80% 至未耗尽提醒、用户偏好；经同意的公告邮件队列与取消；身份邮件和提醒使用固定文案，复核权益和偏好后发送                                                                                     |
| 内容       | 公告、多语言知识库、语言/分类筛选、内容权限、编辑冲突保护                                                                                                                                                           |
| 客户端应用 | 应用信息与 HTTPS 下载地址管理，`/api/v2/client/app/getConfig` 与 `getVersion`                                                                                                                                       |
| 工程运维   | 单 Worker + Static Assets + Cron + D1/KV，`bun run build`/`bun run deploy`，构建摘要、初始管理员、导入、本地备份恢复                                                                                                |

当前范围见 [不实现的功能](retired-support.md)、[订阅模板](subscription-templates.md) 和 [Xboard 数据导入](migration.md)。首次安装不需要迁移旧项目数据；保留的导入器仅用于将当前 Xboard 的约定 JSON 导入业务空库。

已补充上游 `server_push_interval` / `server_pull_interval` 设置，贯通管理页面、严格导入、V1/V2/机器及 WebSocket 配置；上报/拉取默认均为 120 秒，上报限制 30–120 秒以配合 180 秒在线时效，详见 [节点同步间隔](node-intervals.md)。节点批量入库按本批用户主键读取；完整在线快照保留持续在线记录，零增量不写流量明细但保留报告身份；版本缓存延长至一天。当前实测成本及 100–150 用户场景见 [免费额度与容量](free-tier-capacity.md)。

传输已扩展为 TCP、WebSocket、gRPC、HTTPUpgrade，以及 VMess/VLESS/Trojan XHTTP；WebSocket 支持显式 Early Data。后台编辑、V1/V2 节点下发、订阅和导入使用一致参数，Early Data 使用显式字段，不保留旧路径 `ed` 的读取升级分支。客户端支持矩阵与运行边界见 [传输兼容](transports.md)。

XHTTP 已支持受校验的 `extra`：自定义请求头、填充、POST 限制、XMUX 及独立下载地址/TLS。后台、导入、节点下发和 WASM 订阅贯通；独立下载的填充或 noGRPCHeader 与主连接不同等组合保留通用 URI，Mihomo 会明确过滤，见 [XHTTP 高级配置](xhttp-advanced.md)。

ECH 与 VLESS 新加密已提供后台配置、密钥生成/配对检查、节点下发和订阅能力过滤。ECH 当前支持四种 TLS 协议与静态配置/DNS 查询；VLESS 支持单 X25519 认证密钥的三种 appearance 与两种 RTT 模式。高级密钥链、ECH 扩展仍有明确限制，见 [高级 TLS 与加密](advanced-tls.md)。

公告现已支持排序、显隐、软删除及 revision 编辑冲突保护，并提供图片、标签和按用户/版本记住已读状态的弹窗；用户列表使用相同排序，见 [公告管理](notices.md)。机器 WebSocket 同步在单轮内共享间隔设置，下一轮重新读取，设备/流量消息仍独立复核权限。

Shadowsocks 已增加 v2ray-plugin WebSocket/WSS，支持明确的 Host、路径和 mux 参数，并贯通后台、导入、节点配置与 Mihomo/Sing-box/URI 订阅。SIP003 只封装 TCP，UDP 使用原生 Shadowsocks；不支持的格式会过滤而不丢掉传输参数，详见 [SIP003](sip003.md)。

流量报告准备已整体迁入 Rust/WASM：单次调用执行安全整数校验、UTC 分时倍率、排序、计费和原始报告标识；TypeScript 不再逐计数调用 WASM。新项目移除了读取内部旧 WS 数据时自动升级的分支，当前 Xboard 的对外协议适配保持独立，见 [流量核心重写](traffic-core.md)。

节点和运营操作详情见 [节点运营](node-operations.md)、[用户运营](user-operations.md)、[WebSocket](node-websocket.md)、[客户端兼容](client-operations.md)。

新增 VMess/Trojan XHTTP、VLESS/Trojan Reality 主连接与可配置的 Reality 握手目标端口，贯通导入、节点下发及两端订阅。Mihomo Reality 输出明确启用当前 Xray 所需的 X25519MLKEM768；不能表达的协议组合会跳过，不回退 TCP，见 [XHTTP 协议组合](xhttp-protocols.md)。

SOCKS5 与 HTTP/HTTPS 已贯通节点编辑、严格导入、V1/V2 下发及订阅，用户名和密码均来自用户 UUID。用户端可按十种协议筛选，链接与 WASM 预览使用同一条件；格式支持矩阵见 [基础代理](basic-proxies.md)。Rust 构建已合并成一份共享 WASM，见 [本轮范围与验证](shared-wasm.md)。

节点列表新增原始上传/下载累计与单个/批量重置，路径对应上游 `resetTraffic` / `batchResetTraffic`。计数按批次聚合，重置带独立版本和请求去重；保持用户记账与日汇总，并保护重置后新上报的数据。线路别名复用父节点计数，不独立重复累计。

Hy2 新增公网端口跳跃和间隔配置，监听端口保持独立，详见 [Hy2 跳跃](hysteria2-hopping.md)。流量明细保留 30 天并有界清理，日汇总和报告身份仍长期保留，详见 [保留规则](traffic-retention.md)。

## 合同差异与仍未实现项

- 按当前用户要求排除的功能没有运行路由、界面或数据库历史结构。基础身份邮件、固定到期/流量提醒与公告邮件保留。

- 用户续费码只延长管理员已分配的同套餐权益，与上游折扣券/余额业务不同；新注册不自动分配套餐。
- 父子节点采用一层线路别名：协议、组、路由与倍率继承父节点，子节点只改展示和连接入口，不独立鉴权/上报。上游任意父子拓扑与高级中转不能直接照搬。时段使用 UTC 半开区间，不跨午夜，最多 24 段。
- 用户/节点删除采用归档以保留流量和审计。用户归档不可恢复，管理员账号不能批量操作；套餐/分组仍有引用时拒绝删除。批量用户创建每次最多 10 人，管理员另行分配套餐。
- WebSocket 使用入站心跳触发快照比较，通常最多约 25 秒后同步，不是 Redis 广播式即时推送；机器每连接最多 32 个独立节点。节点需要重连、响应 ping，具体发行版本仍需联调。
- 所有授权与流量计算均在节点端实际限速/设备控制之前；在线 IP 和连接数不能识别同 NAT 下的物理设备。无持久报告编号时网络重试仍可能重复计流量。
- SOCKS5/HTTP 不支持额外传输、UDP-over-TCP 或自定义认证字段。SIP003 其它插件/QUIC/任意参数，XHTTP 自定义会话/序号/填充位置、嵌套下载、Reality 下载与其它传输类型仍未实现；`extra` 只接受已验证的字段，不支持任意透传。Reality 主连接支持 VLESS/Trojan 的 TCP/XHTTP，Vision 仍限 VLESS/TCP；Sing-box 的 XHTTP 线路与其它不能表达参数的客户端组合会跳过，不能声称所有协议 × 客户端组合均支持。
- Clash/Stash 可输入受校验的 YAML/JSON，Surge 可输入受校验的 INI/JSON，保存为规范 JSON；不保留注释、锚点、别名或任意扩展字段。DNS/TUN 支持明确的现代字段子集，Surge/Stash 已有原生模板子集；服务端远程规则抓取、第三方代理提供器仍未实现。旧版 Sing-box 降级不属于兼容目标。知识库和公告支持 Markdown 编辑/预览与排版，不执行原始 HTML/插件内容。
- 默认 `/s/{token}` 短地址与长 API 入口复用鉴权/缓存/模板，前缀通过部署变量配置，详见 [短订阅](short-subscriptions.md)。
- 管理接口固定 `/api/v2/admin`，不复刻动态 secure_path；用户 `resetSecurity` 使用 POST；机器 token 仅创建/轮换时显示。错误包含 HTTP 状态与 request_id。
- V2 alive/online 为完整快照，空对象清空，不是逐用户增量；导入仍使用显式 JSON 合同，已支持有序路由、同配置的单层父子关系、UTC 时段语义转换与 AnyTLS/Naive；非 UTC 时段或更复杂拓扑仍需人工整理，不能假定任意上游数据库可直接导入。
- 邮件提醒只向已验证邮箱发送，群发需用户同意；已开始的外部发送不能撤回。事件去重、有限队列与失败重试已实现，真实邮件域配置和送达仍需实际验收。

## 验证边界

真实 workerd/D1/KV 测试覆盖权益、并发变更、续费、流量、节点运营、用户运营、通知队列及 WebSocket。浏览器验证统一 Worker 的实际两端产物、节点操作、用户运营和客户端配置；邮件测试完全使用模拟 provider。

以下为此前的历史测试结果；本轮验收另见 [单一 WASM](shared-wasm.md)。Rust 及官方客户端配置检查覆盖协议组装；43 组本机通信验证覆盖 SS2022 AES、Hy2 Salamander、TUIC、AnyTLS、Naive，以及新增 HTTPUpgrade、WebSocket Early Data 和四种 XHTTP 模式的 TLS / 无 TLS 组合（Naive 仅 TCP，其余包含 TCP/UDP）。其中 39 组完整回归与 4 组明文 XHTTP 分别执行通过。此前另完成 19 组 ECH / VLESS Encryption 本机 TCP/UDP 通信和 2 项 ECH 拒绝不降级验证，详见高级 TLS 文档；原 43 组的历史证据保留。本轮 XHTTP 高级参数另用官方 Xray/Mihomo 完成 16 组 TCP/UDP 与 2 组下载证书拒绝验证，包含实际请求头、填充、HTTP 版本、SNI、POST 限制与第二次会话；见 [XHTTP 高级配置](xhttp-advanced.md)。这些历史结果不涵盖所有协议与传输组合；本轮新增 Reality 数据通路验证见 [XHTTP 协议组合](xhttp-protocols.md)。Surge/QX/Loon/Stash/Surfboard/Shadowrocket 的新增输出尚未在对应终端应用实际运行。

第 7 轮 SIP003 使用官方 v2ray-plugin 1.5.0、Mihomo 1.19.34 和 Sing-box 1.14.6 完成 48 组本机 TCP/原生 UDP 通信及 2 项 WSS 证书拒绝，覆盖五种 SS cipher、WS/WSS、mux 开关、SS2022 多用户、域名/IPv4/IPv6 Host 及全部允许的路径字符；81 项 TS/WASM 校验一致性检查通过。浏览器验证后台与用户预览及保存流程。这是已列组合的本机结果，不代表任意节点端自动支持 SIP003。

第 8 轮新增协议使用最终 WASM 产物与官方 Xray 26.11.9 / Mihomo 1.19.34 完成 28 组 TCP/UDP 通信、2 项错误 Reality 公钥拒绝和 164 项 TS/WASM 一致性检查。39 套业务回归全部通过；其中旧测试对 VMess/Trojan XHTTP 的拒绝预期已改为当前支持合同，并在修正后重新通过。最终构建相对业务回归时的产物仅增加 Reality 的 X25519MLKEM768 输出及 Rust 回归断言，受影响的 API、WASM 校验、真实客户端与浏览器检查已在最终产物重跑。数据库首次安装、备份恢复、节点计数重置与单 Worker 部署工具也已验证；完整证据见 `build/verification.json`。

真实 Cloudflare 部署、免费版 CPU 预算、邮件送达以及具体 Xboard-Node/XrayR 公网端到端验收尚未完成。不以本地回归代替生产环境容量或迁移保证。
