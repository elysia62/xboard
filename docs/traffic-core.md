# 流量核心 Rust/WASM 重写

当前产物已改为 [单一 WASM](shared-wasm.md)，下方耗时和体积属于合并前的历史记录。

2026-12-01 将整批流量报告准备从 TypeScript 迁入 Rust。500 用户的报告原先最多跨 WASM 边界调用 `bill_bytes` 1000 次，现在一次 `prepare_traffic_report` 完成输入校验、UTC 分时倍率、数字用户 ID 排序、逐方向整数计费与原始报告标识。HTTP、WebSocket、机器和 Tidalab 适配器共用这条入口。

## 当前边界

Rust 输入为 `traffic`、`rate_bps`、`rate_time_enable`、`rate_time_ranges` 和服务端 `timestamp`。最多 500 个用户、24 个不重叠时段，用户 ID 为规范十进制 `1..2147483647`，每方向原始字节和计费结果均不得超过 `2^53-1`。倍率最高 100 倍，计算采用 `u128` 乘法和逐方向向上取整，分时窗口按 UTC 左闭右开处理。关闭分时也会校验保存的窗口；跨午夜须拆成两段。

输出 `rows_json` 可直接绑定 D1 的 `json_each`，`identity_json` 只包含排序后的用户 ID 与原始字节，`has_nonzero` 区分空/全零报告，`rate_bps` 表示实际使用的倍率。零流量行继续参与幂等身份；零倍率仍统计原始流量。重复报告不会因倍率或时间窗口变化而重新入账。

TypeScript 保留外部协议适配、节点/机器鉴权、哈希和数据库 I/O。D1 仍在同一事务中检查权限与版本、写报告收据和用户账本，再从实际接纳的事件聚合节点原始用量。Rust 不先对原始报告求节点总量，以免计入不存在或跨组用户。任一行计费溢出在账本事务前失败；数据库累计溢出则由事务整体回滚。

HTTP/WS 先解析外部 JSON，再向 Rust 传入规范化 JSON；原始 HTTP 重复键和 `1.0`/`1e0` 等写法此前已被宿主解析。Rust 对其自身输入拒绝重复字段、非整数字面量和非对象结构，这不代表 HTTP 原文采用同样的词法检查。V2 的省略/`null` 部分不记流量，空数组表示空映射；V1 的流量主体须为映射。既有机器 WebSocket 鉴权可能在业务校验前刷新机器心跳，失败流量不会进入账本或报告收据。

## 全新项目处理

删除旧 WASM `bill_bytes` 导出及 TS `trafficPayload`、`effectiveRate` 和逐计数循环，不保留双轨计费。该入口随后并入单一共享 WASM，实际计费写入仍只由 API 执行。Rust 内部保留整数计费辅助函数用于核心测试。

删除读取早期开发库时把 WS `path` 中 `ed` 自动升级的分支。运行时统一使用显式 `max_early_data` 与 `early_data_header_name`；不提供内部旧库迁移或旧数据兜底。当前 Xboard 的离线导入和对外节点协议适配有各自明确边界。

## 本次验证

- Rust 全工作区 59 项测试、全部 targets/features 的 Clippy 与格式检查通过。
- 当时的两套 WASM、严格 TypeScript、前后台生产资源、Worker dry run 和产物预检通过。
- `node tests/traffic-preparation.mjs` 直接调用真实服务器 WASM，使用独立 BigInt 对照校验不同倍率和 1/10/100/500 用户、UTC 边界、最大整数、输入限制及导出入口。
- 临时 Node + SQLite/Map 适配器下，`traffic-ingestion`、`node-quota`、`node-traffic`、`node-operations`、`transports` 通过；前者覆盖计费、仅接纳同组用量、跨倍率重试、全零/零倍率、非法输入无账本写入和累计溢出完整回滚。

默认 Miniflare 测试仍在初始化时报 `listen EPERM 127.0.0.1`。以上适配器结果不能算作真实 workerd/D1/KV 验收；真实 WebSocket、机器、数据库成本与浏览器仍需在允许回环端口的环境运行。新增 WebSocket 非法流量用例为每次拒绝建立独立连接，检查错误关闭且不生成账本收据。

新增 `test:traffic-core`、`test:traffic-ingestion` 已加入 `test:integration`；完整运行时回归使用现有集成入口。

## 本机测量

Node 26.13.1 下，对照改写前的编译产物逐方向调用与当前批量入口。每项预热 50 次、采样 250 次；包括 JS/WASM 传递和结果序列化，不含 HTTP 解析、D1、KV、网络或报告哈希。旧流程对照未加入外部 Zod 校验，新批量入口包含校验。

| 用户数 | WASM 调用数（前 → 后） | p50 毫秒（前 → 后） | p95 毫秒（前 → 后） |
| ------ | ---------------------- | ------------------- | ------------------- |
| 1      | 2 → 1                  | 0.0075 → 0.0146     | 0.0176 → 0.0246     |
| 100    | 200 → 1                | 0.1906 → 0.1454     | 1.4913 → 1.1359     |
| 500    | 1000 → 1               | 0.8013 → 0.5933     | 1.1373 → 2.5871     |

小报告有整批 JSON 校验的固定开销，500 用户的中位耗时降低，但尾部耗时仍受本机调度影响。该结果不证明所有负载更快，也不等同 Cloudflare CPU 或费用改善。服务器 Worker bundle 从约 2030.6 KiB 增至 2072.0 KiB，浏览器 WASM 从约 796.6 kB 降至 793.1 kB。

持续测量入口 `node tests/performance.mjs` 已包含 1/100/500 用户的批量准备；本次前后对照产物保存在忽略目录 `build/traffic-rewrite-benchmark.json`。
