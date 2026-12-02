# 传输层与客户端兼容范围

VMess、VLESS、Trojan 支持 TCP、WebSocket、gRPC、HTTPUpgrade、H2 和 XHTTP；各传输的节点内核与客户端范围见下文。传输层属于节点 `protocol_settings.transport`，TypeScript 在保存/导入时校验，Rust 在浏览器预览和 Worker 生成订阅时再次校验。Reality 支持 VLESS/Trojan 的 TCP 或 XHTTP；Vision 仍限定 VLESS + TCP + TLS。新增组合及官方内核验证见 [XHTTP 协议组合](xhttp-protocols.md)。

本实现参考固定 Xboard `d826a3b32f73bde24acce2a3ab033c6538ce121d` 的 `ClashMeta.php`、`SingBox.php`、`General.php`，同时核对客户端原生能力。`clash` 格式的这些扩展以 Mihomo 为目标，不保证旧 Clash 内核可用。

## 结构与约束

```json
{
  "transport": {
    "kind": "ws",
    "path": "/proxy?token=example",
    "host": "cdn.example.com",
    "service_name": "",
    "max_early_data": 2048,
    "early_data_header_name": "Sec-WebSocket-Protocol",
    "mode": "auto"
  }
}
```

`kind` 为 `tcp | ws | grpc | httpupgrade | xhttp | h2`，默认 TCP；`path` 默认 `/`，`host` 和 `service_name` 默认空。路径最多 1024 个 UTF-16 单元、2048 个 UTF-8 字节；HTTP 类型必须以 `/` 开头，不含空白、控制字符或 fragment。Host 最多 253 个 UTF-8 字节，拒绝控制字符、空白和 URL 用户信息/路径/查询分隔符。`service_name` 最多 128 个 UTF-16 单元，只有 gRPC 可以非空。

`max_early_data` 为 0..4096 的整数。0 表示关闭，header 必须为空；非零只允许 WebSocket，且 header 必须为 `Sec-WebSocket-Protocol`。不实现自定义 early-data header 或将数据附在 URL 路径的另一种模式。`mode` 默认 `auto`，只有 XHTTP 可以设置其它值；未知字段会被拒绝，不能用额外对象绕过客户端能力检查。

## H2

```json
{
  "transport": {
    "kind": "h2",
    "path": "/h2/",
    "host": "",
    "hosts": ["first.example.com", "second.example.com"]
  },
  "tls": { "enabled": true, "alpn": ["h2"] },
  "node": { "kernel_type": "singbox" }
}
```

H2 支持 VMess、VLESS、Trojan。必须声明 Sing-box 节点内核并启用 TLS；ALPN 留空或仅为 `h2`，不与 Reality、Vision 或 VLESS 新加密组合。订阅显式输出 `h2` ALPN。`hosts` 保留最多 16 个互不重复的 HTTP Host，按 ASCII 大小写去重，每项最多 253 UTF-8 字节；旧单值 `host` 必须为空。其它传输的 `hosts` 必须为空。路径沿用公共长度和字符限制，另外禁止 `?` 和 `%`，避免不同内核对 URL path / query / escape 的处理不一致。

节点配置下发 `network:h2`、`networkSettings:{path,host:[...]}`。Xboard-Node 的 Sing-box 构造器把 `h2` 改为原生 `http`，并原样保留 Host 数组。数组为空表示服务端不限制 Host；客户端输出连接地址作为 Host，避免 Mihomo 的空数组默认变为 `www.example.com`。订阅的 Mihomo `network:h2` / `h2-opts` 仅开放 VMess；VLESS/Trojan H2 仅输出 Sing-box。Mihomo 1.19.34 的 VLESS H2 虽通过 TCP，但对 Sing-box 1.14.6 服务端的 UDP 实测失败（默认 XUDP 与 packetaddr 均失败），因此整个组合过滤，不通过 `udp:false` 隐藏功能损失。Sing-box 三协议均使用 `transport:{type:http,path,host:[...]}`。通用 URI 和其余专用格式会过滤 H2，不丢弃多个 Host 或冒充 TCP。

当前 Xray 26.11.9 已明确移除旧 H2/HTTP transport。不能因为 Xboard-Node 的 Xray 构造器仍有 `httpSettings` 分支，就宣称新 Xray 能启动该配置。参考 [Xray 26.11.9 传输解析](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/transport_internet.go)、[Mihomo 1.19.34 VMess](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/vmess.go)、[Mihomo VLESS](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/vless.go)、[Sing-box HTTP transport](https://sing-box.sagernet.org/configuration/shared/v2ray-transport/)、[Xboard-Node Sing-box 配置构造](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/kernel/singbox/config.go)。

## mKCP 边界

2026-12-02 核对 Xboard-Node `0a29338e1f102a462363ce3527417029f89bab28` 后，仍不开放 `kcp` / `mkcp`。其 Xray `applyStreamSettings` 没有 mKCP 参数分支，直接下发 `networkSettings` 会丢失参数；Sing-box 没有 mKCP transport。Mihomo 1.19.34 的 mKCP 仅实现 VMess，不能用通用 `network` 字段推断 VLESS/Trojan 支持。新 Xray 的 mKCP 又已移除旧 `seed` / `header`，改由 FinalMask 承担，和旧客户端配置不能直接互换。在节点端与客户端的可互通版本和参数转换完成验收前，保存/导入明确拒绝，避免显示为已支持。

参考 [Xboard-Node Xray 构造器](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/internal/kernel/xray/config.go#L462)、[Xray mKCP](https://xtls.github.io/en/config/transports/mkcp.html)、[Mihomo mKCP 字段](https://wiki.metacubex.one/config/proxies/transport/#mkcp-opts)、[Sing-box 传输差异](https://sing-box.sagernet.org/configuration/shared/v2ray-transport/)。

## HTTPUpgrade

```json
{
  "transport": {
    "kind": "httpupgrade",
    "path": "/upgrade",
    "host": "cdn.example.com"
  }
}
```

HTTPUpgrade 使用 HTTP/1.1 Upgrade 握手后的原始字节流。Mihomo 表达为 `network: ws` 加 `ws-opts.v2ray-http-upgrade: true`；这个标记不可省略。Sing-box 表达为 `transport.type: httpupgrade`，独立保留 `path` 和 `host`。通用 URI 使用 `type=httpupgrade`，VMess JSON 链接同时写 `net` 和 `type`。

支持 VMess / VLESS / Trojan；Trojan 仍要求 TLS。HTTPUpgrade 路径禁止 `?` 和 `%`：核验的客户端与节点对查询字符串、百分号转义和字面路径的解释不同，即使 `%2F` 等合法编码也会改变服务端路径匹配值。可以直接填写不含上述字符的 Unicode 路径，不需要手工百分号编码。当前不提供 HTTPUpgrade fast-open 或自定义握手 headers。节点下发沿用 Xboard 的 `network: httpupgrade` 与 `networkSettings: {path,host}`；实际节点端必须包含对应传输实现。参考 [Sing-box V2Ray Transport](https://sing-box.sagernet.org/configuration/shared/v2ray-transport/)、[Mihomo 传输配置](https://wiki.metacubex.one/en/config/proxies/transport/) 和 [Xray HTTPUpgrade 握手实现](https://github.com/XTLS/Xray-core/blob/main/transport/internet/httpupgrade/hub.go)。

## XHTTP

```json
{
  "transport": {
    "kind": "xhttp",
    "path": "/xhttp/",
    "host": "cdn.example.com",
    "mode": "packet-up"
  }
}
```

模式支持 `auto`、`packet-up`、`stream-up`、`stream-one`。当前允许 VMess（明文或 TLS）、VLESS（明文、TLS 或 Reality）及 Trojan（TLS 或 Reality）。VMess/Trojan 的 XHTTP 只输出通用 URI；Mihomo 的 XHTTP 只实现 VLESS，不能让它静默退回 TCP。Mihomo 原生输出 `network: xhttp` 和 `xhttp-opts`；通用 VLESS URI 保留 `type=xhttp`、路径、Host、mode。Sing-box 当前没有原生 XHTTP transport，生成其订阅时会跳过这些节点，不退回 TCP。

XHTTP 路径含 `?` 时只保留通用 URI，Clash/Mihomo 输出会跳过该节点：已核验的 Mihomo 把完整字符串当 URL path，Xray 则分别处理 path 和 query。不能删除查询参数或伪装成等价配置。四种模式均在本机验证了 TLS 与无 TLS 传输；无 TLS 不提供传输加密，适用于管理员明确配置的本地终止 TLS 等场景，不自动替用户关闭 TLS。

`auto` 原样交给节点/客户端，不保证不同内核选出相同模式：核验的 Mihomo 1.19.34 普通 TLS 场景默认 packet-up，而 Xray 的自动选择还取决于 TLS / HTTP 版本。需要固定传输行为时明确选择模式，并使节点端支持该模式。生产中的反向代理必须支持相应流式请求；配置检查无法验证代理链的缓冲、超时或 HTTP 版本协商。

基础路径、Host 和 mode 之外，现支持受校验的 `extra`、独立下载连接、填充、自定义 headers、POST 限制与 XMUX，完整合同和能力限制见 [XHTTP 高级配置](xhttp-advanced.md)。Reality + XHTTP 已支持主连接；Reality 独立下载与任意未知 extra 字段仍不支持，也不将旧 SplitHTTP 自动转换成某个默认模式。导入工具对不可表达的参数给出错误。参考 [Mihomo 传输配置](https://wiki.metacubex.one/en/config/proxies/transport/)、[Mihomo XHTTP 模式实现](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/transport/xhttp/config.go)、[Xray XHTTP 说明](https://github.com/XTLS/Xray-core/discussions/4113) 和 [VLESS URI 约定](https://github.com/XTLS/Xray-core/discussions/716)。

## WebSocket early-data

Clash/Mihomo 输出 `ws-opts.max-early-data` 和 `early-data-header-name`；Sing-box 输出 `transport.max_early_data` 和 `early_data_header_name`。通用 URI 和节点下发采用 Xray 约定：在原始路径查询参数后追加 `ed=N`，例如 `/proxy?token=example&ed=2048`；原有参数保持不变。

新保存数据必须使用上面的两个显式字段。原始 `path` 不允许自带 `ed` 查询键，包括百分号编码的键和多次 `?` 后的键，避免双重配置产生歧义。运行时只读取当前规范结构，不再自动升级早期开发库中嵌入 `path` 的 `ed`；当前 Xboard 的显式离线导入仍在导入边界转换合法外部字段。Rust 的直接输入也只接受规范结构。测试覆盖错误范围、错配 header 和恶意/歧义输入。参考 [Xray WebSocket early-data](https://xtls.github.io/en/config/transports/websocket.html)；项目的 4096 字节上限比 Xray 文档中的最大值更保守。

普通 WS 查询参数与 early-data 是两件事。WS 的路径仍含普通 `?query` 时，Sing-box 输出会跳过该节点；Mihomo 和通用 URI 保留查询参数。实测 Sing-box 1.14.6 的 `URLSetPath` 会把 `?` 编入路径，无法通过该 transport 的原生字段独立表达查询。路径无 query、early-data 使用显式字段时，两种客户端都已验证可用。参考 [Sing-box WebSocket 实现](https://github.com/SagerNet/sing-box/blob/v1.14.6/transport/v2raywebsocket/client.go)、[Sing URLSetPath](https://github.com/SagerNet/sing/blob/dev/protocol/http/link.go) 和 [Mihomo WebSocket 实现](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/transport/vmess/websocket.go)。

## 输出能力

| 传输能力                              | Clash / Mihomo      | Sing-box            | 通用 Base64 URI       | Stash / Surge / Quantumult X / Loon / Surfboard / Shadowrocket 专用格式 |
| ------------------------------------- | ------------------- | ------------------- | --------------------- | ----------------------------------------------------------------------- |
| H2：VMess（Sing-box 节点）            | 原生多 Host         | 原生多 Host         | 跳过                  | 跳过并返回 warning                                                      |
| H2：VLESS / Trojan（Sing-box 节点）   | 跳过                | 原生多 Host         | 跳过                  | 跳过并返回 warning                                                      |
| HTTPUpgrade：VMess / VLESS / Trojan   | 原生字段            | 原生字段            | 保留类型、路径和 Host | 跳过并返回 warning                                                      |
| XHTTP：VLESS 四种模式（含 Reality）   | 路径无 query 时原生 | 跳过并返回 warning  | 保留 mode             | 跳过并返回 warning                                                      |
| XHTTP：VMess / Trojan 四种模式        | 跳过并返回 warning  | 跳过并返回 warning  | 保留协议、mode、extra | 跳过并返回 warning                                                      |
| WS early-data：VMess / VLESS / Trojan | 原生字段            | 路径无 query 时原生 | 路径中的 `ed`         | 跳过并返回 warning                                                      |

上述专用格式的保守过滤表示本项目尚未验证对应表达方式，不表示这些产品永远不支持。不能把通用 Base64 URI 等同于任意客户端专用格式；导入者仍需支持对应 URI 参数。普通 WS 的 Sing-box 输出同样受 query 限制；其余已有格式按原能力生成。所有过滤都进入生成结果的 `warnings`，且只把真正生成的节点加入代理组。

## 本地验证

```sh
export SING_BOX_BIN=/absolute/path/to/sing-box
export MIHOMO_BIN=/absolute/path/to/mihomo
bun run test:clients
node tests/loopback.mjs --transports-only
# 全协议回归：
node tests/loopback.mjs
```

配置检查调用官方 Sing-box 1.14.6 和 Mihomo 1.19.34，读取真实 WASM 生成结果；另检查 URI 参数和不支持格式的过滤。`test:clients` 还会捕获本机 HTTP 握手的真实请求路径，验证 query 限制的依据。配置检查只证明客户端能解析，实际传输由另一套回环测试验证。

回环测试为三个协议的 HTTPUpgrade / WS early-data 分别启动 Sing-box 本地服务端和两种客户端，共 12 组；XHTTP 四模式使用 Mihomo 本地服务端/客户端，TLS 与无 TLS 各 4 组，验证 32 KiB TCP 和随机 UDP 数据。和原有 23 组协议合计 43 组：本轮先完成含 TLS 扩展的 39 组完整回归，再独立完成 4 组明文 XHTTP 验证。全部监听与目的地址限定 `127.0.0.1`，凭据和证书仅在临时目录使用，退出后清理；不会访问公网节点或启用系统 TUN。这些结果不替代真实 Xboard-Node / XrayR 版本的部署联调。

H2 与新增协议字段的 Rust 回归运行 `cargo test -p xboard-core`。覆盖原生字段、Host 数组与边界、ALPN/Reality/Vision 错配、客户端过滤和 mKCP 拒绝。

新增 `SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo bun tests/protocol-fields-clients.ts`，使用真实共享 WASM 输出并调用官方 Sing-box 1.14.6 / Mihomo 1.19.34。当前 10 组原生配置检查及 TCP/UDP 回环全部通过，其中 H2 为 VMess 双客户端、VLESS/Trojan Sing-box，共 4 组；其余覆盖 AES-192-GCM、TUIC 与 AnyTLS。每组传输 32 KiB TCP 和 512 B UDP，TLS 信任临时 CA 并始终验证证书，全部监听与目的地址均为 `127.0.0.1`。日志及内核版本写入 `build/verification-logs/protocol-fields/`。这不替代公网 Xboard-Node 部署验收；上文此前回环数字仍仅指原有 HTTPUpgrade/WS/XHTTP 范围。
