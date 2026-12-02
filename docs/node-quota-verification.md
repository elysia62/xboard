# 节点配额验证记录（2026-12-01）

本次实现后台节点原始流量上限、父子线路共享、订阅过滤、边界缓存失效、重置恢复和导入配额/当前用量。节点流量累计表及事务约束已纳入首次安装用的 `0001_schema.sql`。行为定义见 [节点运营](node-operations.md#节点总流量配额)。

## 已通过

- 锁定依赖安装，浏览器/服务器两套真实 Rust WASM 构建。
- `bun run scripts/build.ts`：TypeScript 严格检查、用户端和管理端生产构建、Wrangler dry run、产物摘要生成。
- `cargo test --workspace --all-features --locked`：49 项 Rust 测试通过。
- `cargo clippy --workspace --all-features --locked -- -D warnings`。
- `node tests/build-entry.mjs`：15 个隔离场景。
- `bun run check:schema`、`bun run preflight --artifacts`、SQLite 基线完整性与外键检查、修改文件格式和 JavaScript 语法检查。

本机使用已安装的 Rust 1.100.1 和 WASM target，临时准备 wasm-pack 0.15.1、wasm-bindgen 0.2.130 及独立 Cargo 缓存，没有运行会安装全局工具链的完整 `bun run build` 启动脚本。上面的 Rust、Schema 和构建检查分别执行。

## 补充逻辑验证

当前沙箱不允许 Miniflare 监听回环端口，另在 `build/offline-verification/` 创建临时适配器：Node 直接加载已编译 Worker 和真实 WASM，SQL 通过 SQLite 执行，D1 batch 适配为本地事务，KV 适配为内存 Map。未改变生产产物或默认测试入口。

在此适配器下，`tests/node-quota.mjs` 与 `tests/node-traffic.mjs` 的 API 断言通过，覆盖：

- 达到精确上限、首次报告即耗尽、并发上报的配额边界。
- 原始计数与用户计费倍率独立；父节点和别名同步隐藏、恢复。
- KV 命中和旧 ETag 下重新生成内容；边界内普通上报保持版本。
- 单个/批量重置、重试去重、失败事务回滚、保留用户账本。
- 创建/修改/复制、取消上限、旧客户端省略字段、大整数限制。
- 已导入计数的物理节点不能通过切换为别名绕过既有用量。

另外运行实际导入器生成 SQL，在独立 SQLite 中验证耗尽节点的配额和计数、别名继承、外键完整性、非法数字和非零别名计数被拒绝。即使传入 `--allow-unmapped`，非法配额/计数也不生成 SQL。

该适配器未模拟分布式 KV、Cloudflare 隔离与调度、浏览器，也不能证明真实 D1 的错误封装和资源限制；这些结果不能标记为真实 workerd/D1/KV 回归通过。临时脚本位于忽略的 `build/` 中，不作为新的测试运行时提交。

另由独立子代理静态复查配额边界、父子身份、导入、事务触发器、缓存键与 ETag，未发现高置信度阻断问题。新增配额查询按物理节点主键读取；实际 D1 读写成本仍需测量。

## 尚待验收

`node tests/node-quota.mjs --browser` 和原生导入测试在 Miniflare 启动时遇到 `listen EPERM 127.0.0.1`。申请扩展沙箱执行被自动审批拒绝，因为当前策略禁用 `sandbox_approval`。

在允许本地回环端口的环境，使用当前产物执行：

```sh
bun run test:integration
bun run test:node-quota-browser
bun run test:node-traffic-browser
node tests/node-operations.mjs --browser
bun run preflight --artifacts
```

浏览器回归脚本已提供。生产 Cloudflare、指定节点发行版本和已下载客户端配置的实际行为仍未验收。

## 本地提交状态

该轮执行时 `.git` 是只读空目录，`git init -b main` 返回 `Read-only file system`，未创建 commit。开发前曾保存的 `/tmp/xboard-before-node-quota-20261201.tar.gz` 随后已随环境重建清理；后续本地基线提交 `ba6d90a` 已包含节点配额和 SIP008 实现。
