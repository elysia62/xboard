# 通用 multiplex 与 TCP Brutal

通用多路复用现已贯通管理员编辑、共享参数校验、Xboard 导入、父子线路、节点配置、用户节点列表和 Rust/WASM 订阅。当前开放 VMess、VLESS、Trojan，支持 `smux`、`yamux`、`h2mux`，默认显式使用 `yamux`。这与 SIP003 插件的 mux、XHTTP 的 XMUX 是独立配置。

## 内核与客户端边界

节点须使用支持 Sing-box multiplex 的内核。核查的 [Xboard-Node Sing-box 配置构造器](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/kernel/singbox/config.go) 对 VMess、VLESS、Trojan 调用 `applyMultiplex`；Shadowsocks 的构造路径未接入此功能，因此当前不对 Shadowsocks 开放。Xray Mux.Cool 是不同实现，不能仅凭同名选项认为可以互通。

订阅只向 Mihomo 和 Sing-box 输出原生参数：分别为 `smux` 和 `multiplex`。其他格式会跳过启用了此功能的线路并报告跳过数量；全部线路被跳过时，订阅 API 返回 422。关闭后不输出相关客户端字段。节点配置始终包含开关，关闭后节点也能收到明确的新状态。

本项目暂不开放与 XHTTP、Vision、VLESS 新加密组合；这是当前验证范围，不表示协议规范普遍禁止这些组合。Brutal 仅开放 TCP 传输，可使用已支持的 TLS/Reality 配置。

## 参数约束

| 参数                           | 约束                                                    |
| ------------------------------ | ------------------------------------------------------- |
| `max_connections`              | 0–1024；0 使用客户端默认                                |
| `min_streams`                  | 0–65535；非零时必须同时设置非零 `max_connections`       |
| `max_streams`                  | 0–65535；与另外两项非零阈值互斥                         |
| `padding`                      | 客户端与节点一致；节点启用后拒绝没有填充的复用连接      |
| `brutal.up_mbps` / `down_mbps` | 按用户上传/下载方向填写；启用时两项均为 1–100000 的整数 |

启用 Brutal 后所有连接数和流数阈值必须为 0；关闭 Brutal 后两个速率必须为 0；关闭 multiplex 时恢复全部默认参数。保存和 Rust 公共输入拒绝未知字段、数组、空值及无法执行的组合。导入器将上游可空字段转换成默认值，兼容其 0/1 布尔表示；转换后仍按相同约束校验，未知字段和无效组合直接拒绝。

上述限制避免保留被内核忽略的设置：当前 [sing-mux 客户端](https://github.com/SagerNet/sing-mux/blob/master/client.go) 在没有 `max_connections` / `max_streams` 时重设 `min_streams`；启用 Brutal 时直接复用首个连接，不再使用这些阈值。官方参数说明见 [Sing-box multiplex](https://sing-box.sagernet.org/configuration/shared/multiplex/)。

## Brutal 带宽方向与部署

速率存储和订阅都按用户视角；节点入站则按相反方向下发。例如用户上传 20 Mbps、下载 80 Mbps，订阅仍是 `up=20 / down=80`，节点得到 `up=80 / down=20`。这是因为两端的 up/down 分别表示本端发送/接收，协商取对应方向较小值；两端写相同非对称数值会错误地把双向速率都限制到 20 Mbps。参考 [sing-mux 客户端](https://github.com/SagerNet/sing-mux/blob/master/client.go) 和 [服务端](https://github.com/SagerNet/sing-mux/blob/master/server.go)。

Xboard 导入保留订阅侧上传/下载数值，报告 `brutal_direction` 警告，说明节点方向会修正。按照导入器既有规则，应用带警告的导入需显式 `--allow-unmapped`；此开关不会绕过未知 multiplex 字段或无效组合的拒绝。

Brutal 需要节点 Linux 内核安装相应模块；面板不安装模块，也不把保存成功视为网络已可用。部署要求见 [Sing-box TCP Brutal](https://sing-box.sagernet.org/configuration/shared/tcp-brutal/)。

## 验证

Rust 单元测试覆盖原生字段、非对称速率、格式过滤与严格参数校验。`tests/multiplex-contracts.mjs` 核对 TypeScript 和 WASM 边界；`tests/multiplex.mjs` 核对节点 V1/V2 下发、用户投影、父子继承、缓存与 ETag；导入和客户端配置套件也包含 multiplex 场景。

2026-12-01 当前构建通过 66 项 Rust 测试、Clippy、类型检查、Schema 与产物预检。多路复用的 70 项 TS/WASM 输入、27 个协议/传输组合、上述接口离线回归和 12 组原生客户端配置生成夹具通过；真实客户端二进制解析不包含在这次结果中。导入器在 Wrangler 应用之前的离线用例通过，包含三种协议的参数保留、方向提示和 24 项硬拒绝；没有执行真实 D1 应用验收。Hy2、基本代理、SIP003、XHTTP 参数回归以及共享 WASM 单一产物校验也通过。

当前环境不能监听本地端口，真实 workerd、浏览器和节点通信验收仍待完成。离线补充测试加载实际构建的 Worker/WASM，以 SQLite/内存缓存适配绑定；它不代表 Cloudflare 运行时、分布式 KV、客户端配置解析或 TCP Brutal 实际吞吐验收。
