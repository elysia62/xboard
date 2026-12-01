# XHTTP extra 与独立下载连接

XHTTP 提供有明确客户端映射的 `extra` 子集；现已扩展 VMess/Trojan 及 VLESS/Trojan Reality 组合，见 [XHTTP 协议组合](xhttp-protocols.md)。管理员编辑、Xboard 导入、节点配置下发和 Rust 订阅渲染采用同一份 Xray camelCase 合同。未知字段和不能安全解释的组合会报错；不会保存后静默丢弃。HY1、支付、邀请、工单等既定排除项未纳入本轮。

参考固定 Xboard `d826a3b32f73bde24acce2a3ab033c6538ce121d`，其通用订阅会把 `network_settings.extra` 编码进 URI。验证客户端为官方 Mihomo `1.19.34`、Xray `26.11.9`。Shadowsocks 的 SIP003 WebSocket/WSS 另见 [SIP003 传输](sip003.md)。

## 配置合同

字段位于 `transport.extra`，默认 `{}`，序列化后最多 16 KiB。仅 VMess/VLESS/Trojan + XHTTP 可填写；其它传输必须保持空对象。`transport.mode` 为 `auto`、`packet-up`、`stream-up` 或 `stream-one`。独立下载不能与 `stream-one` 同用。

范围字段接受整数或规范十进制字符串 `N` / `N-M`，保存为字符串。范围有序且不得有空白、前导零、小数或负号。`scMaxBufferedPosts` 与 `hKeepAlivePeriod` 保持数值类型。

| extra 字段             | 允许值 / 上限                                              | Mihomo 输出                                |
| ---------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| `headers`              | 至多 16 个，单名 64 字节、单值 512 字节、总计 4096 字节    | `headers`                                  |
| `xPaddingBytes`        | `0..8192`；`0` / `0-0` 表示核心默认 `100-1000`；拒绝 `0-N` | `x-padding-bytes`，显式展开零默认          |
| `noGRPCHeader`         | 布尔值                                                     | `no-grpc-header`                           |
| `scMaxEachPostBytes`   | `1..4194304`                                               | `sc-max-each-post-bytes`                   |
| `scMinPostsIntervalMs` | `1..60000`                                                 | `sc-min-posts-interval-ms`                 |
| `noSSEHeader`          | 布尔值，服务端响应行为                                     | 保留节点配置与 URI；客户端无需该服务端字段 |
| `scMaxBufferedPosts`   | 整数 `1..1024`，服务端缓冲                                 | 同上                                       |
| `scStreamUpServerSecs` | `1..3600`，服务端流时长                                    | 同上                                       |
| `xmux`                 | 下表规定的对象                                             | `reuse-settings`                           |
| `downloadSettings`     | 下述独立下载对象                                           | 能准确表达时转为 `download-settings`       |

请求头名称只接受 ASCII HTTP token；值只接受可打印 ASCII，不允许 CR/LF、控制字符或同名的大小写重复。禁止覆盖 HTTP 与 XHTTP 保留头：`Host`、`Connection`、`Proxy-Connection`、`Keep-Alive`、`Content-Length`、`Transfer-Encoding`、`Upgrade`、`TE`、`Trailer`、`Cookie`、`Content-Type`、`Accept-Encoding`、`X-Padding`、`X-Session`、`X-Seq`、`Referer`，另拒绝 `__proto__`。其中 `Referer` 是两核心默认放置 padding 的位置，允许覆盖会造成配置实际失效。

| xmux 字段                             | 范围                                              |
| ------------------------------------- | ------------------------------------------------- |
| `maxConcurrency` / `maxConnections`   | `0..1024`，二者不能同时存在正值                   |
| `cMaxReuseTimes` / `hMaxRequestTimes` | `0..1000000`                                      |
| `hMaxReusableSecs`                    | `0..86400`                                        |
| `hKeepAlivePeriod`                    | 整数 `-1..3600`；`-1` 关闭 ping、`0` 使用核心默认 |

Xray 26.11.9 只有在整个 `xmux` 都为零或为空时才使用默认：`maxConnections=3`、`hMaxRequestTimes=600-900`、`hMaxReusableSecs=1800-3000`。一旦任何字段非零，其余未填字段是零；不能逐字段套用默认。Rust 在生成 Mihomo 时显式还原这一规则。HTTP/2 的 `hKeepAlivePeriod=0` 在两核心均为 45 秒；本轮未测试 HTTP/3。

## 独立下载配置

```json
{
  "headers": { "X-Upload-Route": "primary" },
  "xPaddingBytes": "128-192",
  "noGRPCHeader": true,
  "xmux": { "maxConcurrency": "2", "hKeepAlivePeriod": -1 },
  "downloadSettings": {
    "address": "download.example.com",
    "port": 443,
    "network": "xhttp",
    "security": "tls",
    "tlsSettings": {
      "serverName": "download.example.com",
      "allowInsecure": false,
      "alpn": ["h2"],
      "fingerprint": "chrome"
    },
    "xhttpSettings": {
      "path": "/download/",
      "host": "",
      "headers": { "X-Download-Route": "secondary" },
      "xPaddingBytes": "128-192",
      "noGRPCHeader": true,
      "xmux": { "maxConnections": "1" }
    }
  }
}
```

`address` 必须为 ASCII 域名或 IP，不带 URL、端口、IPv6 方括号或控制字符；`port` 为 `1..65535`，`network` 必须显式为 `xhttp`。`security` 必须显式为 `none` 或 `tls`：前者禁止携带 `tlsSettings`，后者必须提供。

下载 TLS 只允许 `serverName`、`allowInsecure`、`alpn`、`fingerprint`。SNI 必填，验证规则同地址。`allowInsecure` 只接受 false（默认 false）。Xray 26.11.9 已移除 true；本轮不实现下载证书 pinning，不能关闭下载证书校验。ALPN 只允许不重复的 `h2`、`http/1.1`，默认空数组。fingerprint 允许空、`chrome`、`firefox`、`safari`、`edge`、`random`、`unsafe`。

空 fingerprint 遵循 Xray 的 Chrome 默认，Mihomo 显式输出 `client-fingerprint: chrome`。`unsafe` 是 Xray 对标准 Go TLS 的名称，并不关闭证书验证；Mihomo 对应 `client-fingerprint: none`。TLS 下载只选 `http/1.1` 时必须使用 `unsafe`：Xray 的 uTLS 指纹会自带 ALPN，在服务端同时提供 h2 时可能协商 h2、随后仍发送 H1，产生连接失败。该组合已由官方核心实际验证，API 与 Rust 会拒绝不可靠组合。

下载 `xhttpSettings` 只允许必填 `path`、默认空的 `host`，以及可选 `headers`、`xPaddingBytes`、`noGRPCHeader`、`xmux`。path 必须以 `/` 开头，最多 1024 个 UTF-16 单位 / 2048 UTF-8 字节，不含空白、控制字符、BOM 或片段。host 最多 253 字节且不含协议分隔符。拒绝嵌套 `extra`、二级 `downloadSettings`、客户端证书私钥、ECH 私钥、Reality、文件路径和其它未列字段。

下载设置拥有自己的默认值，不继承主连接。Mihomo 的原生对象会继承，Rust 因此显式写入空 headers、独立 xmux、TLS 开关、SNI、ALPN、证书校验、指纹和 `ech-opts.enable=false`。明文下载强制输出 `alpn: [http/1.1]`，这里 ALPN 字段兼作 Mihomo 的 HTTP 版本选择器，TLS 仍关闭。Xray 明文默认使用 H1，Mihomo 空数组会选择 h2c；显式转换用于保持行为一致。

## 能力边界

Clash/Mihomo 支持 VLESS XHTTP，Base64 URI 支持 VMess/VLESS/Trojan XHTTP；Sing-box、Surge、Quantumult X、Loon、Stash、Surfboard、Shadowrocket 当前均过滤 XHTTP 节点并返回 warning。

Mihomo 1.19.34 下载对象不支持独立 `xPaddingBytes`、`noGRPCHeader`，只能继承主连接。因此只有主连接与下载连接的**有效值相同**才输出 Clash。例如主 padding `128-192`、下载省略会分别得到 `128-192` 和 `100-1000`，必须过滤。Base64 URI 会完整保留独立值，不把主值复制进去。

Mihomo 将 `?` 当作路径字符，Xray 则拆分路径与查询参数。主路径或下载路径含查询时仅输出 Base64 URI；不会重写为另一种含义。URI 中 `extra` 使用 JSON 后进行 URL 编码，路径内的转义与下载独立配置可保留。

未实现的 Xray 额外功能包括 padding 混淆放置、session/seq 自定义放置、uplink 数据放置、HTTP/2 细调、sockopt、Reality 下载、下载 ECH、下载 HTTP/3 等，输入会明确拒绝。多端点下载仍要求反向代理将同一 XHTTP 会话路由到同一个服务端会话表；仅填写另一台不共享会话的服务器无法完成传输。

## 验证与复现

```sh
bun run build
XRAY_BIN=/path/to/xray MIHOMO_BIN=/path/to/mihomo \
  XHTTP_EVIDENCE_DIR=build/verification-logs/round-5 \
  bun run test:xhttp-advanced-clients
```

`--capabilities-only` 检查最终浏览器 WASM 的格式边界；完整脚本会运行配置检查和回环传输。脚本只使用 `127.0.0.1`，创建临时 UUID、临时证书和两类 echo 服务。TLS 使用明确加入测试信任集的证书；正例均执行证书验证。Xray 服务端 routing 与 freedom finalRules 仅放行当次本机 echo 端口，其余目的地阻断。

测试包含 16 组真实 TCP/UDP 传输，每组 98 KiB TCP、UDP echo 与第二次 TCP 会话：四种 mode × 两客户端、明文独立下载 × 两客户端、TLS H1 独立下载 × 两客户端、独立默认值/h2 × 两客户端、Xray 独立 padding、Xray 下载查询。HTTP/2 TLS 反向代理记录实际 header、padding 长度、SNI、HTTP 版本，并断言 packet-up 每个 POST 不超过配置的 16 KiB，再转发给官方 Xray 服务端，因此能检测配置字段被忽略或错误继承。

另外两组证书负例均让独立下载使用错误 SNI，必须在下载 TLS 握手失败，不能发送下载 HTTP 请求。Mihomo 负例额外给主连接 `allowInsecure=true`，证明下载验证未继承主连接的关闭状态；Xray 负例主连接保持证书验证，因为当前核心已移除 `allowInsecure=true`。主连接既有 TLS 合同未在本轮修改；带历史 `allowInsecure=true` 的主连接 URI 仍需使用支持该参数的客户端，不能视为与 Xray 26.11.9 全参数兼容。Rust 44 项测试覆盖递归字段拒绝、范围、原生字段、URI 保真和能力过滤；API、导入、浏览器操作与 TS/WASM 一致性由对应本轮测试记录。

官方 Xray Linux amd64 发布包下载后，对照 GitHub release API 提供的 SHA-256 验证，再只解出 `xray` 可执行文件。包 SHA-256 为 `b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82`，解出二进制 SHA-256 为 `e87bce586acdb9136aa5b1f1d9c8db9f1ea1d145b6d86368c7f6f662f9f6a66d`。验证结果保存在 `build/verification-logs/round-5/xhttp-native-results.json`，记录实际二进制版本和哈希。没有重新执行不受本轮影响的原 43 组传输及上轮 19 组高级 TLS 回环。

## 官方依据

- [固定 Xboard 的通用订阅](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/General.php)
- [Xray 26.11.9 发布与校验资产](https://github.com/XTLS/Xray-core/releases/tag/v26.11.9)
- [Xray XHTTP 配置解析和默认值](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/transport_method.go)
- [Xray XHTTP 下载与 HTTP 版本选择](https://github.com/XTLS/Xray-core/blob/v26.11.9/transport/internet/splithttp/dialer.go)
- [Xray TLS 指纹](https://github.com/XTLS/Xray-core/blob/v26.11.9/transport/internet/tls/tls.go)
- [Mihomo VLESS/XHTTP adapter 与下载覆盖字段](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/vless.go)
- [Mihomo XHTTP transport](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/transport/xhttp/client.go)
- [Mihomo uTLS none 的定义](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/component/tls/utls.go)
