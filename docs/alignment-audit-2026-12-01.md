# Xboard 源码对齐复核（2026-12-01）

## 结论与核查方法

以去除商业模块后的自有面板为目标，核心业务流程已有较完整的代码实现；以直接替换上游面板、原样使用所有节点参数和第三方接口为目标，仍有实质缺口。没有建立逐字段、逐行为的完整验收分母，因此不以百分比表示完成度。

本次通过 `git ls-remote --symref https://github.com/cedar2025/Xboard.git HEAD` 和临时浅克隆确认，上游默认分支 `master` 仍为 [`d826a3b32f73bde24acce2a3ab033c6538ce121d`](https://github.com/cedar2025/Xboard/tree/d826a3b32f73bde24acce2a3ab033c6538ce121d)。复核了上游路由、节点模型、节点配置与订阅服务、礼品卡模型，并与本项目路由、校验合同、Schema、导入器和 Rust 模型比较。这是源码复核，不是完整运行验收。

后续实现进度：节点总流量配额已补齐后台编辑、父子继承、用户订阅过滤、计数边界缓存失效及导入用量保留。下表仍记录本次源码审查时的缺口，当前行为见 [节点运营](node-operations.md)。

## 范围划分

- 支付、购买、订单、钱包、佣金、退款和邀请按项目已声明范围排除，不计作待补齐功能。
- 仓库还将 HY1、快捷邮件登录、Captcha、Telegram、插件、主题、工单及可编辑邮件模板列为不实现或暂不实现；这些范围声明见 [对齐核查](xboard-alignment.md) 和 [支持类功能范围](retired-support.md)。它们不能仅因不涉及支付就自动算作已保留功能。
- 管理员首次分配、同套餐续费码、归档保留历史属于本项目的业务选择。上游礼品卡支持通用、套餐、盲盒等类型，本项目不复刻其全部奖励系统，见上游 [GiftCardTemplate.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/GiftCardTemplate.php)。

## 已有实现

| 领域       | 源码确认的覆盖                                                                  | 主要边界                                     |
| ---------- | ------------------------------------------------------------------------------- | -------------------------------------------- |
| 身份与账户 | 注册、登录、邮箱验证/恢复、会话、改密、封禁                                     | 登录方式和接口合同并非全部复刻               |
| 权益与续费 | 套餐、分组、管理员分配、限速/设备数、五种重置策略、容量与版本保护、原子续费兑换 | 续费不能首次开通或更换套餐                   |
| 节点类型   | 上游现有 11 类节点类型均有对应入口；Hysteria 对应保留的 Hy2                     | 类型存在不代表该类型所有参数都支持           |
| 订阅       | 10 种输出格式、筛选、浏览器预览、Clash/Mihomo 与 Sing-box 模板                  | SIP008 已补齐；自定义模板和字段为受支持子集  |
| 通信与统计 | UniProxy、V2 HTTP、机器模式、WebSocket、报告去重、原始节点计数和日汇总          | WebSocket 同步时机、快照语义和上游有区别     |
| 运营与内容 | 批量用户操作、流量排名、公告、知识库、固定通知、审计、任务、备份工具            | 知识库为纯文本；实际邮件送达和云端运行未验收 |

本项目入口见 [API](../apps/api/src/index.ts)、[共享校验](../packages/contracts/src/index.ts)、[Rust 模型](../crates/xboard-core/src/model.rs) 和 [事务约束](../packages/database/migrations/0002_invariants.sql)。

## 保留范围内的具体差异

| 项目                    | 上游行为与依据                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 当前实现与影响                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 节点总流量配额          | 节点有 `transfer_enable`，订阅列表排除累计流量达到上限的节点；见 [ServerService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/ServerService.php) 的 `getAvailableServers`                                                                                                                                                                                                                                       | [Schema](../packages/database/migrations/0001_schema.sql) 的节点表没有该配额，[订阅筛选](../apps/api/src/modules/subscriptions.ts) 没有该判断。已有原始计数和重置，不等于已有节点配额控制 |
| 通用 multiplex / Brutal | 节点模型及 Mihomo/Sing-box 输出含相关参数；见 [Server.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/Server.php)、[SingBox.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/SingBox.php)                                                                                                                                                                       | 当前协议合同没有通用 multiplex；[导入器](../scripts/import-xboard.ts) 明确拒绝启用的 multiplex。已有 SIP003 mux 和 XHTTP XMUX 不代表通用 multiplex 已实现                                 |
| 端口范围与 Hy2 跳跃     | 上游支持端口范围，订阅下发 `ports` / `server_ports` 与 `hop_interval`；见 [ServerService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/ServerService.php) 和 [SingBox.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/SingBox.php)                                                                                                                         | 当前节点端口为单个整数，Hy2 合同没有跳跃字段，相关源配置不能原样使用                                                                                                                      |
| 自定义节点配置          | 上游管理端接收并向节点下发 `custom_outbounds`、`custom_routes`、`cert_config`；见 [ServerSave.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Requests/Admin/ServerSave.php) 和 [ServerService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/ServerService.php)                                                                                                 | 本项目已有 block/direct/dns/proxy 路由，但没有上述通用字段链路。证书和更复杂节点配置仍由节点侧配置                                                                                        |
| Shadowsocks 细节        | 上游单独实现 `flag=shadowsocks` 的 SIP008 JSON，模型包含 SS2022 ChaCha20；见 [Shadowsocks.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/Shadowsocks.php)、[Server.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/Server.php)                                                                                                                                | 随后已补齐 `shadowsocks` / `sip008`，使用持久 UUID 和实时用量，见 [SIP008](sip008.md)；SS2022 仅接受 AES-128/AES-256。也没有上游 SIP008 输出中允许的 `aes-192-gcm`                        |
| 原生订阅模板            | 上游 Surge、Stash 分别读取各自模板；见 [Surge.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/Surge.php)、[Stash.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/Stash.php)                                                                                                                                                                                 | 当前可编辑模板只支持 Clash 和 Sing-box；DNS/TUN、规则及扩展字段仍受严格子集限制                                                                                                           |
| API 与订阅地址          | 上游含动态后台路径、GET `resetSecurity`、V2 用户路由、可配置 `/s/{token}`；见 [AdminRoute.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Routes/V2/AdminRoute.php)、[UserRoute.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Routes/V2/UserRoute.php)、[web.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/routes/web.php) | 当前后台固定 `/api/v2/admin`，重置使用 POST，未挂载 V2 用户路由或短订阅路径；原版主题、自有客户端和脚本不能假定直接可用                                                                   |
| WebSocket 与机器安装    | 上游通过 Redis 通知推送配置/用户变化，提供机器安装命令；见 [NodeSyncService.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/NodeSyncService.php)、[MachineController.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Http/Controllers/V2/Admin/Server/MachineController.php)                                                                                           | 当前主要由心跳触发快照比较，约一个心跳周期后同步；机器 token 仅创建/轮换时展示，`getToken` / `installCommand` 返回 409。具体节点发行版本仍需联调                                          |

已有文档还明确限制单层父子线路别名、UTC 时段倍率、ECH/VLESS 高级密钥组合、任意模板字段和 JSON 导入合同，见 [完整差异清单](xboard-alignment.md)。这些限制没有因主流程存在而消失。

## 本次验证与后续顺序

本次将 Node 固定版本、CI、README 与部署说明统一到本机 `26.13.1`。构建入口测试在模拟失败时出现错误日志未刷出的问题，已让夹具同步写入错误并等待子进程输出关闭；`node tests/build-entry.mjs` 的 15 个隔离场景通过，`bun run check:schema` 通过。

节点配额实现后已安装锁定依赖并生成两套 WASM、前端和 Worker 产物；类型检查、49 项 Rust 单元测试、Clippy、Schema 检查、构建入口 15 场景和产物预检均通过。测试中的文件 URL 已改用 `fileURLToPath`，修复中文工作目录下找不到产物的问题。

实际 workerd/D1/KV 与浏览器测试被当前沙箱的回环端口限制阻止，扩展权限执行也被审批策略拒绝。另以 Node 加载实际 Worker/WASM、用 SQLite 和内存 Map 适配数据库/缓存，节点配额与原始流量重置套件通过；生产导入器生成的配额/用量 SQL 在 SQLite 中验证通过。这个补充验证不证明 Cloudflare 运行时、分布式 KV 或浏览器行为，完整验收仍待完成，详见 [本次验证记录](node-quota-verification.md)。

建议按以下顺序推进：

1. 在可监听本机端口的环境完成当前版本 workerd/D1/KV 和浏览器回归，并选定实际使用的节点程序和客户端做端到端验收。
2. 节点配额与订阅过滤已实现；完成真实运行时验收后，再评估节点端是否还需要主动断开既有连接。
3. 按真实节点配置补 multiplex/Brutal、端口范围与 Hy2 跳跃、自定义出站/证书配置。
4. SIP008 已补齐；继续按客户端需求补原生模板及必要 API/短订阅地址兼容，并为每项建立行为级验收。
