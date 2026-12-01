# SIP008 验证记录（2026-12-01）

本次增加第十种订阅格式、持久线路 UUID、经典 AEAD/SIP003 渲染、实时账户用量与 ETag、前后台选择和 JSON 下载。实现边界见 [SIP008](sip008.md)，WASM 打包与宿主边界见 [架构](architecture.md#能否把整个项目做成一个-wasm)。

## 已通过

- `cargo test --workspace --all-features --locked`：53 项测试通过，含 4 项新增 SIP008 场景。
- `cargo clippy --workspace --all-features --locked -- -D warnings`。
- `bun run build:wasm`：浏览器和服务器两套真实 WASM 构建。
- `bun run scripts/build.ts`：严格 TypeScript、两套前端生产构建、Wrangler dry run、完整产物摘要。没有发布到云端。
- `bun run check:schema`、`bun run preflight --artifacts`，修改文件的格式和 JavaScript 语法检查。

使用本机 Node 26.13.1、Bun 1.4.5、Rust 1.100.1，临时准备 wasm-pack 0.15.1 和 wasm-bindgen 0.2.130。没有运行会安装全局工具链的完整 `bun run build` 启动脚本，相关检查分别执行。

## 离线逻辑验证

沿用忽略目录 `build/offline-verification/` 内的临时适配器：Node 加载真实已编译 Worker/WASM，SQLite 适配 D1 事务，内存 Map 适配 KV。`tests/sip008.mjs`、`tests/sip003.mjs` 与 `tests/node-quota.mjs` 在该适配器下通过。

SIP008 测试覆盖原名、IPv6、公开端口、经典密码与插件参数、当时两套 WASM 的线路列表一致性（现已合并为单一模块，见 [本轮验证](shared-wasm.md)）、UUID 唯一与不可更改、复制和别名的新身份、修改后的稳定身份、组权限和过滤、无兼容节点的 422、实时用量和 JSON ETag、304、旧 token 与封禁/额度耗尽的 403。特别验证流量上报没有改变节点或用户配置版本时，旧 ETag 仍返回最新用量。KV 中只存无用量的静态 JSON。

独立子代理复查 Rust 能力判断、数据库默认值/不可变性、创建/复制/导入显式列、父子同步、备份恢复、缓存与最终 ETag，没有发现阻断问题。另用内存 SQLite 验证 200 个随机 UUIDv4 合法且唯一、整行恢复保留 UUID；这不代表真实 D1 export/restore 已验收。

## 待真实运行时验收

默认 `node tests/sip008.mjs` 在 Miniflare 初始化时报 `listen EPERM 127.0.0.1`，因此不能把本次离线测试计作 workerd、D1/KV 或浏览器测试通过。前后台浏览器用例已扩展到现有 `tests/sip003-browser.mjs` 并沿用其 CI 入口，验证格式选择、预览 UUID/插件和 `subscription.json` 下载。

允许回环端口的环境中执行：

```sh
bun run test:sip008
bun run test:sip003-browser
bun run test:integration
bun run preflight --artifacts
```

真实 SIP008 客户端导入、Cloudflare D1/KV 和节点连接尚未验收。浏览器预览省略可选用量，测试比较的是线路列表，不是与 API 完整正文完全相同。

该轮执行时 `.git` 是只读空目录，未创建 commit；此前 `/tmp` 的源码快照随后随环境重建清理。后续已建立本地基线提交 `ba6d90a`，包含本轮 SIP008 与此前节点配额实现。
