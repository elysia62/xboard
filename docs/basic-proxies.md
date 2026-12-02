# SOCKS5 与 HTTP/HTTPS

项目使用 `socks` 和 `http` 作为节点协议值。HTTP 的 TLS 开关关闭时为明文 HTTP CONNECT，开启时为 HTTPS 代理；用户名和密码字段与 SOCKS5 相同。每名用户的用户名、密码均为其 UUID，节点通过 V1/V2 用户接口取得相同凭据；不接受固定认证覆盖。SOCKS5 支持原生 TCP/UDP，HTTP CONNECT 仅代理 TCP；两者均可选择 TLS，不能叠加 WS、gRPC、XHTTP、Reality、VLESS 加密或 SIP003。

关闭 TLS 时必须清除 SNI 和跳过证书验证。SOCKS5 over TLS 可设置 SNI、证书验证，使用外部 TLS 终止或支持该入站的服务端。显式选择托管的 Sing-box 后，SOCKS5 使用明文，HTTP 可使用 TLS。Xboard-node 的 Xray 启动检查不接受这两个协议。原生 UDP 数据报不会因为 TCP 控制连接启用 TLS 而加密。

| 格式                     | 明文 SOCKS5 | SOCKS5 over TLS                       |
| ------------------------ | ----------- | ------------------------------------- |
| Clash / Mihomo、Stash    | 支持        | 支持；独立 SNI 与连接地址不一致时过滤 |
| Sing-box                 | 支持        | 过滤，原生 SOCKS outbound 无 TLS 字段 |
| Surge、Quantumult X      | 支持        | 支持 SNI 和证书验证                   |
| Base64 URI、Shadowrocket | 支持        | 过滤，避免丢失 TLS 语义               |
| Loon、Surfboard、SIP008  | 过滤        | 过滤                                  |

HTTP/HTTPS 支持 Clash/Mihomo、Sing-box、Surge、Quantumult X 和 Base64 URI；Stash 在 TLS 开启且独立 SNI 与连接地址不一致时过滤。Loon、Surfboard、Shadowrocket、SIP008 过滤 HTTP 节点。HTTP 的 TLS 配置保留 SNI 与证书验证，启用 HTTPS ECH 需要明确的域名 SNI 和有效证书，订阅仅向 Sing-box 下发公开配置。官方出站字段见 [Sing-box HTTP](https://sing-box.sagernet.org/configuration/outbound/http/)。

无法表示的配置会被跳过并返回警告；整份订阅无可用节点时 API 返回 422。后台配置预览和用户的订阅请求使用同一份 WASM 与协议筛选条件。

`test:basic-proxies` 覆盖权限、节点 CRUD、V1/V2 下发、ETag、客户端能力、非法输入无副作用、增量上报去重和封禁。`test:basic-proxies-contracts` 比较 TypeScript 与真实 WASM 对原生传输、TLS 和移除字段的校验。`test:basic-proxies-browser` 覆盖表单切换、十个协议选项与双端预览。`test:basic-proxies-clients` 使用 `MIHOMO_BIN` / `SING_BOX_BIN` 指向的官方二进制，在本机验证 SOCKS5 TCP/UDP、HTTP/HTTPS TCP、错误密码和 TLS 证书拒绝。本轮执行结果与环境限制见 [单一 WASM 与协议范围](shared-wasm.md)。
