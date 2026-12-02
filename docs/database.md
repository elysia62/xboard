# D1 Schema 与 Xboard 对应

Wrangler 从迁移目录直接读取唯一的建库文件 [0001_schema.sql](../packages/database/migrations/0001_schema.sql)。本地安装和云端部署使用同一文件，执行成功后 Wrangler 在 `d1_migrations` 中登记文件名，后续部署会跳过已登记的迁移。

```sh
bun run check:schema
bun run db:migrate:local
```

`check:schema` 在开启外键的内存 SQLite 中建库，检查数据库完整性、外键和设置版本触发器。`db:migrate:local` 应用到本地 D1。建库文件定义全部业务表、视图、索引、触发器及初始设置。订单、价格、钱包、支付、邀请、工单、附件、邮件通知、可编辑邮件模板及为它们保留的历史冻结结构均不存在。

当前基线适用于空库。保留早期开发库时，可用 `bun run setup:local --persist-to /tmp/xboard-fresh-check` 在另一个空目录初始化。首次云端部署使用空 D1。

## 数据约定

- 时间使用 UTC Unix 秒；前后端不混用毫秒。
- 流量使用字节安全整数，最大 `2^53-1`；速率使用 Mbps。
- 节点流量倍率为 `rate_bps`，`10000` 表示 1 倍，`15000` 为 1.5 倍，上传与下载分别向上取整到字节。
- 布尔使用受 `CHECK` 约束的 0/1；协议设置使用经过 TypeScript 与 Rust 校验的 JSON 文本。
- 节点 `subscription_id` 是创建时生成的唯一随机 UUIDv4，供 SIP008 识别线路；不可更改，备份恢复保留它，复制或新建别名重新生成。
- 核心表采用 `STRICT`、外键、唯一索引与事务触发器；D1 SQL 不是 MySQL dump 的直接替代。

## 当前表对应

| 表                                                      | 上游对应或扩展               | 当前职责                                                               |
| ------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------- |
| `v2_user`                                               | Xboard 用户                  | 身份、套餐、权限组、用量、有效期、限速与设备数；运行查询只选择现行字段 |
| `sessions`                                              | Sanctum 会话                 | 只存随机 token 的 SHA-256 摘要，可逐会话撤销                           |
| `login_attempts`                                        | 登录限频扩展                 | 原子统计 IP/账户摘要桶                                                 |
| `account_registration`                                  | 注册事件扩展                 | 配置版本与注册时间，无自动权益授予                                     |
| `v2_plan`                                               | Xboard 套餐                  | 权限模板、续费开关、容量和重置策略                                     |
| `plan_capacity_usage`                                   | 容量视图                     | 仅统计有效权益，与管理员分配和兑换事务共用                             |
| `user_service_change`                                   | 管理员权益扩展               | 不可变请求、前后快照、操作者与原因                                     |
| `renewal_batch`, `renewal_code`, `renewal_redemption`   | 续费码扩展                   | 只存码摘要，原子消费次数、延长同套餐、记录幂等结果                     |
| `v2_server`, `v2_server_group`                          | 统一节点与权限组             | 十种协议、节点 token 摘要、协议配置和组授权                            |
| `server_group_members`                                  | `group_ids` 关系投影         | 节点变更时在同事务同步，支持索引授权                                   |
| `v2_server_machine`, `v2_server_machine_load_history`   | 机器实体                     | token 摘要、节点绑定、每分钟负载历史槽位                               |
| `node_status`, `node_metrics`, `node_online_connection` | 节点状态扩展                 | 最近心跳、指标及连接数覆盖快照                                         |
| `traffic_batch`, `node_report_batch`                    | 报告幂等扩展                 | 报告身份、内容摘要和首次写入所有权                                     |
| `traffic_event`, `user_traffic_daily`                   | 用户/节点流量统计            | 原始和计入额度的用量、按日合并                                         |
| `node_traffic`                                          | 节点累计流量                 | 原始上传/下载字节及独立重置版本，不改变用户额度或节点配置版本          |
| `traffic_reset_log`, `traffic_reset_event`              | 重置记录扩展                 | 自动幂等边界、清零前用量和不可变事件                                   |
| `online_device`                                         | 在线设备状态                 | 节点/用户/IP 快照，超时失效和跨节点 IP 去重                            |
| `job_state`, `job_runs`                                 | 任务运维扩展                 | 三类现行任务的租约、状态、固定错误类别和有界历史                       |
| `v2_subscribe_templates`                                | Xboard 订阅模板              | 六个客户端的模板原文与规范 JSON、单格式启用、revision                  |
| `v2_settings`, `revisions`                              | 设置与缓存版本               | 非敏感现行设置和同事务递增的缓存版本                                   |
| `v2_notice`, `v2_knowledge`                             | 公告与知识库                 | 文本内容、可见性；知识库按语言过滤且支持编辑版本                       |
| `v2_server_route`, `server_route_binding`               | Xboard 服务端路由 / 关系扩展 | 有序规则、版本与引用保护                                               |
| `node_admin_operation`                                  | 节点变更扩展                 | 请求幂等、事务版本断言与批量全有或全无                                 |
| `admin_user_operation`, `admin_user_operation_item`     | 用户运营扩展                 | 批量/归档请求摘要、操作者及结果                                        |
| `audit_log`                                             | 管理审计                     | 操作、目标与安全摘要，不写密码或 token                                 |

## 事务保护

管理员权益变更在同一 INSERT 事务核对管理员身份、`config_version` 和当前容量，读取实时用量，写前后快照、权益和审计。兑换码同事务核对启用状态、有效期、总次数、个人限额、绑定用户、套餐和用户版本；失败时不部分消耗次数。请求编号唯一约束保证重试只产生一次结果。

`plan_capacity_usage` 以未到期或无限期权益统计人数；封禁、流量耗尽仍占名额。容量缩减不撤销已有权益，过期成员恢复时重新申请名额。容量、节点授权和续费条件只依赖现行权益。

流量事件首次插入才累加账户与日统计。相同报告 ID、相同内容的重试不重复计入用量，相同 ID 不同内容冲突。没有稳定报告 ID 的原生增量请求无法区分重试，重复发送会再次累计。超过 30 天的流量明细分批删除，但日汇总和两类报告收据继续保留；收据禁止 UPDATE/DELETE，明细清理后原 ID 仍不能重复入账或换内容。见 [流量记录保留](traffic-retention.md)。

自动重置以用户和计划时间去重，并比较当前 `next_reset_at`；重放不会清零新的用量。日历锚点的月、日独立保存，避免月末和闰日漂移。

## 当前业务约束

`reset_policy` 是用户/套餐的权威重置策略，API 投影为 `reset_traffic_method`。用户保留周期锚点和计划时间，套餐支持跟随系统策略。`service_generation`、`config_version`、`traffic_epoch` 分别隔离权益变更、授权缓存和用量重置，均属于有效业务字段。

用户、管理员权益变更、注册事件、兑换记录和运营请求保留必要的审计与幂等历史。禁止直接删除用户和节点，归档后不能恢复授权；这些约束保护正在运行的业务，不是为尚未发布的旧版本保留兼容层。独立 `node_traffic` 记录每批已接受报告的原始字节，清零只修改自身累计值、版本和重置时间，不改写用户日统计或节点设置。

订阅模板 JSON 最大 64 KiB，总数最多 100 个；同格式只能启用一个模板，版本触发器使订阅缓存失效。节点的单层父子关系、权限组和有序路由引用由事务约束与同步触发器保护。机器负载采用每分钟覆盖槽位，每机器最多 1440 条。

`job_state` 记录 `traffic_reset` 和 `cleanup` 的运行状态。

公告自创建即具有排序、版本、软删除、图片、标签和弹窗字段；知识库自创建即具有语言与版本，编号使用 AUTOINCREMENT 防止删除后复用；备份恢复须保留 sqlite_sequence，避免旧编辑请求命中新文章。管理更新核对版本，删除保留身份，详见 [公告](notices.md)。

## 新建与备份恢复验证

`tests/noncommercial.mjs` 检查排除表/字段确实不存在、旧业务路由 404，以及人工分配、容量、兑换并发重试、订阅、节点用户和 Cron。`tests/retired-support.mjs` 检查没有支持类存储或入口、身份邮件接口已删除、审计不可变。`tests/extended-protocols.mjs` 在完整基线上检查协议 CHECK、失败事务整体回滚、关系投影及版本递增。

`tests/tooling-runtime.mjs` 使用真实 Wrangler 在临时目录新建 D1、导出并恢复到另一个空目录，逐表比对有效权益、续费码和用量、节点累计、机器小数指标、图片/标签/弹窗公告、多语言及复杂引号换行文本，以及所有视图与触发器。恢复后继续验证审计不可改、兑换及流量重试只应用一次；不使用本地开发库，也不访问云端。备份导入时先建表、恢复数据，再安装索引与触发器，避免重复计算权益或流量。
