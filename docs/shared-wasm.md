# 单一 WASM 与协议范围

当前支持十种协议类型：VLESS、VMess、Shadowsocks（含 SS2022 AES-128 / AES-256）、Trojan、AnyTLS、Hysteria2、SOCKS5、TUIC 5、Naive、HTTP/HTTPS。HTTP 与 HTTPS 共用 `http` 类型，通过 TLS 开关区分，前后台节点列表显示对应名称。Mieru 暂不支持；Reality、ECH、SIP003 和 XHTTP 作为相应协议的配置能力，按客户端能力校验。

TUIC 的三种拥塞算法、两种 UDP 模式与节点下发已恢复。Naive 保留原生 Sing-box outbound / naive+https URI、强制 TLS 和客户端能力过滤；HTTP/HTTPS 保留每用户认证、TCP CONNECT、独立 SNI 和证书验证。表单、API、公开节点投影、导入、数据库及 Rust 渲染器使用相同协议范围，详见 [协议参数](protocols.md) 和 [基础代理](basic-proxies.md)。

`build:wasm` 执行一次 wasm-pack，输出 `packages/wasm/generated/xboard_wasm_bg.wasm`。浏览器适配器异步初始化，Worker 适配器同步加载预编译模块；不再使用 server feature。密码、密钥和计费纯函数共享，但真实凭据、授权和持久化仍由 API 管理。私钥不会因共享编译而进入用户节点投影或订阅。

前后台的 Vite 构建引用相同字节码；合并静态目录时验证文件一致，管理端改用共同 `/assets/…wasm` 地址并删除重复文件。Worker 打包也验证只有一个 WASM 且字节与共享产物一致。最终静态目录有一个下载文件，Worker 上传包另封装同一份字节，HTML/CSS 与宿主入口仍作为各自的运行资源。

增加 Surge/Stash 模板后的共享模块为 1,030,340 字节，SHA-256 为 `4fa412f3a45538f09fba3dda3ab6de111c48ecb88c917a09aeb3e46ef6d76079`。Vite 报告 gzip 约 302.23 kB；完整 Worker 模块合计约 2169.7 KiB。仍只有一次 Rust 编译和一个前后台静态 WASM 地址。

新库基线接受十个协议值，不提供旧开发数据库升级链。API 的协议参数和 Rust 公开节点模型严格拒绝 Mieru 字段。导入时 Mieru 类型及 `mieru`、`traffic_pattern` 参数即使使用 `--allow-unmapped` 也会拒绝，不生成导入 SQL；TUIC 的拥塞控制与 UDP 参数正常保留。

## 合并时的验证记录

- Rust 60 项测试与 Clippy 通过；TypeScript、Schema、前后台生产构建、Worker dry run 通过。
- `test:wasm` 检查生成目录、Worker 包和静态目录各一个 WASM、相同 SHA-256、前后台引用共同静态 URL。独立初始化同步/异步宿主，对十协议、HTTPS 和两种 SS2022 的三种输出格式做 39 组一致性检查，包含 Naive 在 Clash 中的能力过滤；数据库和 Rust 拒绝 Mieru。
- XHTTP 协议组合 194 项、SIP003 边界 81 项、SOCKS5/HTTP 边界 47 项 TS/WASM 检查通过。
- 新编译 Worker 与真实 WASM 在 Node + SQLite/Map 临时适配器中通过基础协议、AnyTLS/Naive、SOCKS5/HTTP/HTTPS、SIP003、高级 TLS 五套业务回归，覆盖节点保存、权限、V1/V2 配置、ETag、TLS 变更、订阅筛选、上报去重和密钥隔离。
- 导入套件执行 dry-run 至 Wrangler apply 前的全部断言，包含恢复的 TUIC、Naive、HTTP/HTTPS、Mieru 拒绝、账户权益、SQL 约束与失败不产出 SQL。客户端套件执行真实 WASM 生成及字段断言。
- 浏览器与原生客户端 fixtures 已恢复 TUIC/Naive/HTTP 覆盖，并补充 HTTP/HTTPS 表单、节点类型显示、TCP-only 与证书拒绝场景；脚本通过语法检查。

当前环境禁止监听本机端口；上述临时适配器只验证应用与 SQLite 行为，不替代真实 workerd/D1/KV、浏览器、原生代理通信或 Wrangler apply。浏览器与原生客户端套件本轮未运行；未部署到云端。可在允许监听的环境执行 `bun run build`、`bun run test:integration`、浏览器套件及设置官方二进制后的 `test:clients` / `test:loopback` / `test:basic-proxies-clients`。

## Hy2 跳跃与流量明细保留

后续新增 [Hy2 跳跃](hysteria2-hopping.md) 和 [流量明细保留](traffic-retention.md)，当前产物重新通过 TypeScript、前后台构建、Worker dry run、Schema 与发布摘要预检。单 WASM 的 39 组两端一致性检查，以及 XHTTP/SIP003/基础代理合同检查继续通过。实际编译 Worker/WASM 的 Node SQLite/Map 适配器通过协议、扩展协议、流量入账、节点累计与新明细保留回归；真实 workerd/D1/KV、浏览器、端口映射通信及云端成本仍未验收。
