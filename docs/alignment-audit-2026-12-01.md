# Xboard 源码对齐复核（2026-12-01）

## 结论与核查方法

以去除商业模块后的自有面板为目标，核心业务流程已有较完整的代码实现；以直接替换上游面板、原样使用所有节点参数和第三方接口为目标，仍有实质缺口。没有建立逐字段、逐行为的完整验收分母，因此不以百分比表示完成度。

本次通过 `git ls-remote --symref https://github.com/cedar2025/Xboard.git HEAD` 和临时浅克隆确认，上游默认分支 `master` 仍为 [`d826a3b32f73bde24acce2a3ab033c6538ce121d`](https://github.com/cedar2025/Xboard/tree/d826a3b32f73bde24acce2a3ab033c6538ce121d)。复核了上游路由、节点模型、节点配置与订阅服务、礼品卡模型，并与本项目路由、校验合同、Schema、导入器和 Rust 模型比较。这是源码复核，不是完整运行验收。

后续实现进度：节点总流量配额、SIP008、单一共享 WASM 已完成；范围收敛到十种协议，Mieru/HY1 不在范围内。本轮继续补充 [Hy2 端口跳跃](hysteria2-hopping.md) 、[30 天流量明细清理](traffic-retention.md) 、[通用 multiplex/Brutal](multiplex.md) 与 [节点高级配置](node-custom-config.md)。下表按当前代码更新，历史运行结果不代表最新产物已完成部署验收。

## 范围划分

- 支付、购买、订单、钱包、佣金、退款和邀请按项目已声明范围排除，不计作待补齐功能。
- 仓库还将 Mieru、HY1、快捷邮件登录、Captcha、Telegram、插件、主题、工单及可编辑邮件模板列为不实现或暂不实现；这些范围声明见 [对齐核查](xboard-alignment.md) 和 [支持类功能范围](retired-support.md)。它们不能仅因不涉及支付就自动算作已保留功能。
- 管理员首次分配、同套餐续费码、归档保留历史属于本项目的业务选择。上游礼品卡支持通用、套餐、盲盒等类型，本项目不复刻其全部奖励系统，见上游 [GiftCardTemplate.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/GiftCardTemplate.php)。

## 已有实现

| 领域       | 源码确认的覆盖                                                                            | 主要边界                                          |
| ---------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 身份与账户 | 注册、登录、邮箱验证/恢复、会话、改密、封禁                                               | 登录方式和接口合同并非全部复刻                    |
| 权益与续费 | 套餐、分组、管理员分配、限速/设备数、五种重置策略、容量与版本保护、原子续费兑换           | 续费不能首次开通或更换套餐                        |
| 节点类型   | VMess、VLESS、SS（含 AES SS2022）、Trojan、AnyTLS、Hy2、TUIC 5、Naive、SOCKS5、HTTP/HTTPS | 类型存在不代表该类型所有参数都支持                |
| 订阅       | 10 种输出格式、筛选、浏览器预览、Clash/Mihomo、Sing-box、Surge、Stash 模板                | SIP008 已补齐；自定义模板和字段为受支持子集       |
| 通信与统计 | UniProxy、V2 HTTP、机器模式、WebSocket、报告去重、原始节点计数和日汇总                    | WebSocket 同步时机、快照语义和上游有区别          |
| 运营与内容 | 批量用户操作、流量排名、公告、知识库、固定通知、审计、任务、备份工具                      | 知识库支持 Markdown；实际邮件送达和云端运行未验收 |

本项目入口见 [API](../apps/api/src/index.ts)、[共享校验](../packages/contracts/src/index.ts)、[Rust 模型](../crates/xboard-core/src/model.rs) 和 [事务约束](../packages/database/migrations/0002_invariants.sql)。

## 保留范围内的具体差异

| 项目                    | 上游行为与依据                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 当前实现与影响                                                                                                                                                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 节点总流量配额          | 节点有 `transfer_enable`，订阅列表排除累计流量达到上限的节点；见 [ServerService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/ServerService.php) 的 `getAvailableServers`                                                                                                                                                                                                                                       | 已实现节点配额、父子继承、订阅过滤及跨额度边界缓存失效；现有连接是否立即断开仍取决于实际节点程序，见 [节点运营](node-operations.md)                                                                                |
| 通用 multiplex / Brutal | 节点模型及 Mihomo/Sing-box 输出含相关参数；见 [Server.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/Server.php)、[SingBox.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/SingBox.php)                                                                                                                                                                       | 已接通 VMess/VLESS/Trojan 的编辑、导入、节点下发和 Mihomo/Sing-box 订阅；其他格式过滤，Brutal 修正服务端速率方向，组合限制及内核要求见 [多路复用](multiplex.md)                                                    |
| 端口范围与 Hy2 跳跃     | 上游支持端口范围，订阅下发 `ports` / `server_ports` 与 `hop_interval`；见 [ServerService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/ServerService.php) 和 [SingBox.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/SingBox.php)                                                                                                                         | 已增加 Hy2 公网跳跃端口与间隔，贯通表单、导入及支持格式的订阅；监听端口仍为单个整数，端口转发需节点侧配置，见 [跳跃边界](hysteria2-hopping.md)                                                                     |
| 自定义节点配置          | 上游管理端接收并向节点下发 `custom_outbounds`、`custom_routes`、`cert_config`；见 [ServerSave.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Requests/Admin/ServerSave.php) 和 [ServerService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/ServerService.php)                                                                                                 | 已接通目标内核声明、自定义出站、原生路由子集及六种证书模式；原生出站仅结构校验，切换内核、证书撤回和实际加载仍需节点侧确认，见 [边界](node-custom-config.md)                                                       |
| Shadowsocks 细节        | 上游单独实现 `flag=shadowsocks` 的 SIP008 JSON，模型包含 SS2022 ChaCha20；见 [Shadowsocks.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/Shadowsocks.php)、[Server.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/Server.php)                                                                                                                                | 随后已补齐 `shadowsocks` / `sip008`，使用持久 UUID 和实时用量，见 [SIP008](sip008.md)；SS2022 仅接受 AES-128/AES-256；ChaCha20 无法接入现有多用户身份链，见 [限制依据](ss2022-chacha20.md)。也未开放 `aes-192-gcm` |
| 原生订阅模板            | 上游 Surge、Stash 分别读取各自模板；见 [Surge.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/Surge.php)、[Stash.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/Stash.php)                                                                                                                                                                                 | 已补 Surge INI/JSON 与 Stash YAML/JSON；四种模板的 DNS、组、规则仍为严格子集，Surge/Stash 终端验收待完成                                                                                                           |
| API 与订阅地址          | 上游含动态后台路径、GET `resetSecurity`、V2 用户路由、可配置 `/s/{token}`；见 [AdminRoute.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Routes/V2/AdminRoute.php)、[UserRoute.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Routes/V2/UserRoute.php)、[web.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/routes/web.php) | 已补可配置短订阅路径和统一链接输出，见 [短订阅](short-subscriptions.md)；后台仍固定 `/api/v2/admin`，重置使用 POST，未挂载 V2 用户路由；原版主题不能假定直接可用                                                   |
| WebSocket 与机器安装    | 上游通过 Redis 通知推送配置/用户变化，提供机器安装命令；见 [NodeSyncService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/NodeSyncService.php)、[MachineController.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Controllers/V2/Admin/Server/MachineController.php)                                                                                           | 当前主要由心跳触发快照比较，约一个心跳周期后同步；机器 token 仅创建/轮换时展示，`getToken` / `installCommand` 返回 409。具体节点发行版本仍需联调                                                                   |

已有文档还明确限制单层父子线路别名、UTC 时段倍率、ECH/VLESS 高级密钥组合、任意模板字段和 JSON 导入合同，见 [完整差异清单](xboard-alignment.md)。这些限制没有因主流程存在而消失。

## 本次验证与后续顺序

本次将 Node 固定版本、README 与部署说明统一到本机 `26.13.1`。构建入口测试在模拟失败时出现错误日志未刷出的问题，已让夹具同步写入错误并等待子进程输出关闭；`node tests/build-entry.mjs` 的 15 个隔离场景通过，`bun run check:schema` 通过。

当时节点配额实现后已安装锁定依赖并生成两套 WASM（现已合并为单一共享产物）、前端和 Worker 产物；类型检查、49 项 Rust 单元测试、Clippy、Schema 检查、构建入口 15 场景和产物预检均通过。测试中的文件 URL 已改用 `fileURLToPath`，修复中文工作目录下找不到产物的问题。

实际 workerd/D1/KV 与浏览器测试被当前沙箱的回环端口限制阻止，扩展权限执行也被审批策略拒绝。另以 Node 加载实际 Worker/WASM、用 SQLite 和内存 Map 适配数据库/缓存，节点配额与原始流量重置套件通过；生产导入器生成的配额/用量 SQL 在 SQLite 中验证通过。这个补充验证不证明 Cloudflare 运行时、分布式 KV 或浏览器行为，完整验收仍待完成，详见 [本次验证记录](node-quota-verification.md)。

建议按以下顺序推进：

1. 在可监听本机端口的环境完成当前版本 workerd/D1/KV 和浏览器回归，并选定实际使用的节点程序和客户端做端到端验收。
2. 节点配额与订阅过滤已实现；完成真实运行时验收后，再评估节点端是否还需要主动断开既有连接。
3. Hy2 跳跃已补齐参数链路，仍需实际端口映射通信验收；通用 multiplex/Brutal 已接通受支持组合，仍需节点与客户端互通验收；节点自定义出站/证书已接通受约束的字段链路，仍需完整节点配置验收。
4. SIP008、Surge/Stash 模板子集和短订阅地址已补齐；继续验收实际客户端与节点版本的行为。
