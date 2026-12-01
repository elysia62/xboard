# XHTTP 协议与 Reality

本轮对照最新版 Xboard `d826a3b32f73bde24acce2a3ab033c6538ce121d`，补齐 VMess / Trojan 的 XHTTP 以及 VLESS / Trojan 的 Reality + XHTTP。上游版本于 2026-11-29 通过 Git HEAD 再次核对；官方客户端为 Xray `26.11.9`、Mihomo `1.19.34`。四种模式和 [XHTTP extra 合同](xhttp-advanced.md) 共用严格校验，不接受任意协议字段透传。

## 配置与客户端范围

| 协议与安全层      | 传输           | Base64 通用 URI | Clash / Mihomo                  | 其它专用格式 |
| ----------------- | -------------- | --------------- | ------------------------------- | ------------ |
| VMess，明文或 TLS | XHTTP 四种模式 | 支持            | 过滤                            | 过滤         |
| Trojan，TLS       | XHTTP 四种模式 | 支持            | 过滤                            | 过滤         |
| VLESS，Reality    | XHTTP 四种模式 | 支持            | 支持，仍受 extra 与路径能力限制 | 过滤         |
| Trojan，Reality   | XHTTP 四种模式 | 支持            | 过滤                            | 过滤         |
| Trojan，Reality   | TCP            | 支持            | 支持                            | 过滤         |

Mihomo 的 VMess / Trojan outbound 没有 XHTTP 传输分支。上游 Xboard ClashMeta 也没有对应输出；本实现明确过滤这些组合并返回 warning，避免生成能解析却实际使用 TCP 的节点。Sing-box 没有 XHTTP transport；其它专用客户端尚无本项目验证过的等价表达，因此同样过滤。通用 URI 支持不意味着任何接收 URI 的客户端都支持这些参数。原有 VLESS 明文 / TLS XHTTP 继续使用原合同。

VMess URI 使用 `vmess://Base64(JSON)`，保留 `net`、`type`、`path`、`host`、`mode`、`alpn`，`extra` 是 JSON 字符串，与最新版 Xboard General 的结构一致。VLESS / Trojan 使用查询参数，Reality 的 `security=reality`、`pbk`、`sid`、`sni`、`fp` 与 XHTTP 的 `type`、`path`、`host`、`mode`、`extra` 同时保留。未指定 Reality 指纹时输出 `chrome`。

新增 VMess / Trojan XHTTP 与全部 Reality XHTTP 要求 TLS 启用时保持证书验证；显式 ALPN 只允许 `h2`，或留空使用核心默认。VMess 可以明确选择不启用 TLS，Trojan 必须启用 TLS。新 VMess / Trojan XHTTP 暂不接受 ECH，原因是本轮验证的 URI 不能完整表达该组合。Reality 只允许 VLESS / Trojan、TCP / XHTTP、明确的 ASCII 域名 SNI，不能同时使用 ECH 或关闭验证。Vision 仅允许 VLESS + TCP，不能与 XHTTP 混用。

普通 VMess / Trojan TLS XHTTP 可以使用严格的独立下载配置；Reality + XHTTP 暂不允许独立下载，避免将握手认证错误继承到另一端点。未知 extra、私钥下载字段、不可表达的组合在保存和导入时拒绝，不会先保存再忽略。

## 节点下发与导入

`protocol_settings.transport` 仍为同一结构，`kind:xhttp`、四种 `mode` 与 `extra` 不需要新增数据库列。V1 UniProxy、V2 HTTP 与机器 WebSocket 共用节点配置函数，输出 `network:xhttp`、完整 `networkSettings`；Reality 下发 `tls:2` 与配对密钥。

新增 `protocol_settings.reality_server_port` 是 Reality 握手目标的端口，整数 `1..65535`，默认 443。它对应上游 `reality_settings.server_port`，输出到节点端 `tls_settings.server_port`。它不是面板连接节点的 `port`，也不是节点监听的 `server_port`。目标主机来自 SNI。此字段与 `reality_private_key` 仅用于管理员编辑及已鉴权的节点配置，不进入用户节点投影、订阅或审计详情。未启用 Reality 时目标端口必须保持默认，防止残留设置产生歧义。

导入严格保留最新版 Xboard 的 VMess / Trojan `network_settings` 与 VLESS / Trojan `reality_settings`。上游的字符串目标端口会规范化为整数；越界端口、密钥不匹配、Reality 独立下载和未知网络参数会使整次导入阻断，即使启用 `--allow-unmapped` 也不会输出可执行 SQL。管理表单切换 VMess / VLESS / Trojan 时保留有效 XHTTP 设置；切换不支持 Reality 的协议会清理密钥和目标端口。

## 最新 Reality 握手

Xray 26.11.9 固定依赖的 REALITY `4bb46b2afd8b` 要求 ClientHello 在可选 X25519 之前包含 X25519MLKEM768 key share。Mihomo 1.19.34 为兼容旧服务端，默认移除该 key share。本轮真实回环定位到这个默认行为导致认证失败并退回普通证书验证；公钥、Short ID 与目标端口均正确也无法连接。

因此 Rust 统一给 Clash Reality 节点输出 `reality-opts.support-x25519mlkem768: true`，覆盖 VLESS TCP / XHTTP 及 Trojan TCP。它是最新核心的固定映射，不增加用户开关，也不通过跳过证书验证绕过失败。真实测试同时用错误公钥验证两个客户端必须拒绝连接。

## 本地验证

```sh
bun run build
bun run test:xhttp-protocols
bun run test:xhttp-protocols-contracts
bun run test:xhttp-protocols-browser
XRAY_BIN=/absolute/path/to/xray MIHOMO_BIN=/absolute/path/to/mihomo \
  VERIFICATION_DIR=build/verification-logs/round-8 \
  bun run test:xhttp-protocols-clients
```

API 测试检查管理员权限、V1/V2 下发、握手目标端口、私钥隔离、客户端能力过滤、非法参数无写入与 ETag 更新。164 个 TypeScript / Rust 比较用例覆盖八协议、五传输、安全模式以及 SNI / ALPN / ECH / Vision / 下载边界。浏览器测试保存和重载 VMess / Trojan XHTTP，生成 Reality 后保持 XHTTP，核对管理端和用户端 WASM 预览与 Worker 输出一致，检查 390px 表单和切换协议后的密钥清理。

原生脚本直接读取最终浏览器 WASM 的订阅结果。测试矩阵包含 VMess 明文 / TLS、Trojan TLS / Reality、VLESS Reality 各四种 XHTTP 模式，Trojan Reality TCP，以及 VMess / Trojan TLS 独立下载；Mihomo 对其真实支持的 VLESS Reality XHTTP 与 Trojan Reality TCP 运行相同测试。每组校验约 96 KiB 随机 TCP 数据和 UDP echo，独立下载断言实际走过另一监听端口。错误 Reality 公钥必须被两个客户端拒绝，且不能有代理数据到达 echo 服务。

最终 `bun run build` 产物已通过 API、164 项合同比较、双端浏览器验证，以及 **28 组真实 TCP/UDP 与 2 组错误公钥拒绝**，四个进程均以 0 退出。证据位于 `build/verification-logs/round-8/xhttp-protocols-*-final.log`；`xhttp-protocols-results.json` 逐项记录原生结果，`xhttp-protocols-environment.json` 记录实际使用的官方二进制版本、二进制 SHA-256、浏览器 WASM SHA-256 与测试脚本 SHA-256。原有导入和传输测试中的旧拒绝项已改为最新支持组合的正例，并保留不支持协议的原子拒绝断言，两套回归均通过。

所有服务、握手目标和 echo 地址均为 `127.0.0.1`。Xray 服务端 routing 与 freedom finalRules 只放行当次 echo 端口。TLS 信任只加入临时测试证书；脚本不会连接公网代理或开启 TUN。临时用户、密钥、证书和子进程在退出时清理。配置检查与回环结果不覆盖任意 Xboard-Node / XrayR 版本及公网代理链，实际节点仍须使用具有对应传输能力的内核。

## 官方依据

- [最新版 Xboard General URI 输出](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/General.php)
- [最新版 Xboard ClashMeta 输出](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/ClashMeta.php)
- [最新版 Xboard Server 配置模型](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/Server.php)
- [Xray 26.11.9 XHTTP 拨号与安全层](https://github.com/XTLS/Xray-core/blob/v26.11.9/transport/internet/splithttp/dialer.go)
- [Xray 26.11.9 Reality 参数校验](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/transport_security.go)
- [Xray 固定 REALITY 依赖版本](https://github.com/XTLS/Xray-core/blob/v26.11.9/go.mod)
- [该 REALITY 服务端 ClientHello 校验](https://github.com/XTLS/REALITY/blob/4bb46b2afd8b/tls.go)
- [Mihomo VMess outbound](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/vmess.go)、[Trojan outbound](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/trojan.go)、[VLESS XHTTP outbound](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/vless.go)
- [Mihomo Reality 参数](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/reality.go)及[实际 ClientHello 行为](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/component/tls/reality.go)
