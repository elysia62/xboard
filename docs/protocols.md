# 节点协议参数与密钥

节点管理提供协议表单与高级 JSON，保存前共用 TypeScript 校验；订阅由 Rust/WASM 再次校验和生成。切换协议会清理不适用的参数，避免把旧配置错误带到新协议。数据库从单个 `0001_schema.sql` 初始化，一次建立十种协议约束、外键、节点分组与缓存版本触发器。

## 管理端表单核对

固定上游管理端的实际新建表单中，VMess、VLESS、HTTP 默认明文，Trojan 默认 TLS，TUIC v5 选中 BBR、HTTP/3 和 Native。AnyTLS 的“使用默认方案”写入 `stop=8` 与第 0–7 包规则，已有草稿仅在管理员点击后替换。Hysteria2、TUIC 和 HTTPS 可配置 ECH。显式使用 Xboard-node 的 Xray Hysteria2 入站时，表单使用 h3，提供基础协议和端口跳跃。节点发布与客户端支持情况见[高级 TLS](advanced-tls.md)。[上游管理端产物](https://github.com/cedar2025/xboard-admin-dist/tree/ef5f43da335092cbff8fdf0ad7ff9b4d92d7d0d7)

`bun run test:node-protocol-workflows` 在 1440px 和 390px 下逐一执行十种协议的新建、编辑、复制和协议切换，并从实际管理 API 复读每次保存的内容。每个副本有新的数字 ID、自定义标识为空，初始隐藏并停用。Reality、SS2022 和 Hysteria2 混淆按副本生成独立凭据。原版还列出 Mieru、Hysteria v1、TUIC v4、VLESS mKCP 和历史 XTLS flow，本项目的表单仅提供已实现的协议和传输。Naive 使用经过验证的 HTTPS 入站，Xboard-node 的 Sing-box SOCKS5 入站使用明文，独立代理或外部 TLS 终止点可启用 TLS。

## 十种协议的运行时字段

本表以 Xboard `d826a3b` 的模型及节点服务为基准。管理 API 与离线导入共用协议校验。V1 UniProxy 和 V2 的 `/config` 传送监听、证书、私钥及其他入站选项，`/user` 传送用户 ID 和 UUID。客户端从订阅获得连接地址、用户凭据和公开 TLS 字段。[Xboard 协议模型](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Models/Server.php#L178-L325) · [Xboard 节点配置](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Services/ServerService.php#L251-L369) · [Xboard Sing-box 订阅](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/SingBox.php)

| 协议        | V1/V2 节点配置和凭据                                                                                                    | 客户端映射及互通边界                                                                                                                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VMess       | UUID、传输、TLS/ECH、multiplex                                                                                          | Mihomo、Sing-box 可用 TCP/WS/gRPC，H2 要求 Sing-box 入站。XHTTP 使用 Xray URI。                                                                                                                                     |
| VLESS       | UUID、flow、传输、TLS/Reality、私有 decryption                                                                          | Vision 限 TCP。Mihomo 和 URI 支持 VLESS Encryption。H2 走 Sing-box，XHTTP 走支持的 Mihomo 配置或 Xray URI。                                                                                                         |
| Trojan      | UUID 作为密码、SNI、TLS/Reality、传输、multiplex                                                                        | 常规 TLS 可用 Mihomo/Sing-box。H2 走 Sing-box。XHTTP 走 Xray URI。                                                                                                                                                  |
| Shadowsocks | cipher、SIP003 插件、AES-2022 server_key，按 UUID 派生用户密钥                                                          | Mihomo/Sing-box 支持两种多用户 AES-2022。经典 AEAD 可用 SIP008。AES-192 要求 Sing-box 入站。SIP003 仅实现 v2ray-plugin WS/WSS。                                                                                     |
| Hysteria2   | PHP 下发名为 hysteria，version=2。UUID 作密码，含 TLS、Salamander 与双向 Mbps                                           | Mihomo/Sing-box 支持静态 ECH。跳跃端口仅供客户端，Sing-box 的单端口段使用 443:443。显式 Xray 节点仅支持 h3，拒绝 Salamander 与 ECH。托管 Sing-box 的 v2 入站构造器未采用面板带宽值，上传/下载字段仍用于原生客户端。 |
| TUIC 5      | UUID 同时作 UUID 与密码。拥塞算法、TLS、默认 h3。上游服务端固定 auth_timeout=3s、heartbeat=3s、zero_rtt_handshake=false | 原生客户端有独立的 UDP 模式、心跳和 0-RTT。Mihomo 心跳用毫秒，Sing-box 用时长字符串。静态 ECH 仅用 Sing-box。当前节点代理的 TUIC 入站采用拥塞和 TLS，未读取上述三个固定字段。                                       |
| AnyTLS      | UUID 作密码。按原样下发服务端 padding_scheme，含第 2 包条件 c                                                           | Mihomo/Sing-box 的会话超时、检查间隔和最少空闲会话数在客户端生效，填充方案由握手同步。两种内核均支持静态 ECH。                                                                                                      |
| Naive       | 用户名是十进制用户 ID，密码是 UUID，启用 TLS                                                                            | Sing-box/Cronet 使用原生 HTTP/2，通用链接使用 naive+https。客户端验证证书。实际禁用服务端 ECH 时，Cronet 可继续传输，因此当前拒绝 Naive+ECH。                                                                       |
| SOCKS5      | 明文入站以 UUID 同时作用户名、密码。当前托管 Sing-box 仅构造明文入站                                                    | 明文可用 Mihomo/Sing-box，TCP 和 UDP 均获验证。外部 TLS 终止或支持 TLS 的服务端可供 Mihomo 使用。Xboard-node 的 Xray 启动检查不接受 SOCKS5。                                                                        |
| HTTP/HTTPS  | HTTP CONNECT 的用户名、密码均为 UUID。TLS 模式下发 SNI 与证书设置                                                       | 两个内核均可发送 TCP CONNECT。启用 ECH 后仅生成 Sing-box。Xboard-node 的 Xray 启动检查不接受 HTTP。                                                                                                                 |

托管内核的限定对应 Xboard-node `0a29338`。服务启动和重载都会校验内核声明的协议，Sing-box 的构造器另行决定实际写入的入站字段。[运行时协议检查](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/internal/service/service.go#L1154-L1167) · [Xray 协议声明](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/internal/kernel/xray/xray.go#L97-L102) · [Xray Hysteria2 入站](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/internal/kernel/xray/config.go#L403-L459) · [Sing-box 的 Hysteria2、TUIC、AnyTLS、Naive 与 SOCKS/HTTP 入站](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/internal/kernel/singbox/config.go#L639-L800)

上游还列有 simple-obfs、TCP HTTP 伪装、mKCP、Hysteria 1、TUIC 4、Mieru 以及单用户 SS2022 ChaCha20。这些选项超出当前协议合同。Apple 专用客户端以公开配置文档与输出断言为验收依据，本机原生连接使用 Linux 版内核。[Shadowsocks 的插件选项](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Protocols/ClashMeta.php#L270-L307) · [传输支持范围](transports.md) · [SS2022 ChaCha20 限制](ss2022-chacha20.md)

## Shadowsocks SIP008

提供 `flag=shadowsocks` / `sip008` 的 JSON 订阅、持久线路 UUID、实时用户流量和前后台预览。支持 AES-128/192/256-GCM、ChaCha20-IETF-Poly1305 与 SIP003；SS2022 仍使用下述其他客户端格式。字段与兼容边界见 [SIP008](sip008.md)。

## Shadowsocks AES-192-GCM

新增经典 AEAD `aes-192-gcm`，凭据仍为用户 UUID，不使用 SS2022 的服务器密钥。保存时要求节点 `kernel_type:singbox`：Sing-box 和 Mihomo 支持该方法，而核验的 Xray 26.11.9 `cipherFromString` 没有此算法。仅输出 Mihomo、Sing-box、SIP008 与通用 SIP002 URI；其它专用格式在没有可靠能力证据时过滤。Sing-box 节点的 Shadowsocks inbound 不实现 SIP003 插件，所以此算法不能同时启用 SIP003。

参考 [Sing-box 方法列表](https://sing-box.sagernet.org/configuration/outbound/shadowsocks/)、[Mihomo 方法列表](https://wiki.metacubex.one/config/proxies/ss/#cipher)、[Xray 26.11.9 Shadowsocks 算法解析](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/shadowsocks.go)。

## Shadowsocks 2022

支持多用户 AES 方法 `2022-blake3-aes-128-gcm` 和 `2022-blake3-aes-256-gcm`。服务器密钥分别为 16 / 32 字节，使用标准 Base64 编码。管理端「生成服务器密钥」调用 `POST /api/v2/admin/server/manage/generateKey {kind:"ss2022",cipher}`；密钥由 Web Crypto 安全随机数生成，只填入编辑草稿，保存节点后才生效。

```json
{
  "cipher": "2022-blake3-aes-128-gcm",
  "ss2022": { "server_key": "由生成按钮得到的标准 Base64 密钥" }
}
```

用户密钥遵循参考 Xboard `Helper::uuidToBase64`：截取 UUID **字符串 UTF-8 字节**的前 16 / 32 字节后 Base64 编码，而不是把 UUID 解析为 16 字节。Rust `ss2022_user_key` 同时供订阅生成与测试使用，浏览器和 Worker 得到相同结果。UniProxy `/user` 继续下发原始 UUID，兼容节点端按相同规则派生；`/config` 下发 `cipher` 和 `server_key`。

客户端密码组合为 `server_key:user_key`。Clash/Mihomo 与 Sing-box 将其写入密码字段；URI 按 SIP002 的 AEAD-2022 规则对 userinfo 分量编码，不再对整个 userinfo 使用旧式 Base64。Surge / Quantumult X 保守跳过这些节点，未提供 SS2022 ChaCha20 或多跳身份链；ChaCha20 与现有单端口多用户实现的限制见 [核查说明](ss2022-chacha20.md)。SIP003 已支持 [v2ray-plugin WebSocket/WSS](sip003.md)。参考 [Sing-box 多用户入站](https://sing-box.sagernet.org/configuration/inbound/shadowsocks/) 和 [Shadowsocks SIP002](https://shadowsocks.org/doc/sip002.html)。

服务器密钥是授权客户端连接时必需的共享密钥，会出现在已授权用户的订阅和节点列表中。其权限范围由节点用户组控制；不能将含凭据的内容公开缓存或粘贴到日志。轮换服务器密钥需要节点重新拉取配置，并让该节点所有用户更新订阅；它和节点 API 鉴权 token 是两个独立凭据。

旧 Xboard 导入优先使用显式 `server_key`。缺少该字段时，只有提供精确源 `created_at` 才会按参考 Helper 的 `Base64(MD5(timestamp) 十六进制字符串前 N 字节)` 恢复旧服务器密钥，不能用导出时间猜测。此算法仅为迁移保持已有客户端兼容；新节点始终使用随机密钥。父子节点仍需在导出前展开并提供实际服务器密钥。

## Hysteria2

```json
{
  "hysteria2": {
    "obfs": { "enabled": true, "password": "自己的混淆密码" },
    "up_mbps": 20,
    "down_mbps": 80,
    "ports": "443,20000-21000",
    "hop_interval": 30
  }
}
```

支持 Salamander 混淆。启用后密码必须非空，不含控制字符，UTF-8 最多 256 字节；关闭时清空密码。带宽使用整数 Mbps，0 表示不指定固定带宽。Rust 将其映射到 Clash 的 `obfs/obfs-password/up/down`、Sing-box 的 `obfs/up_mbps/down_mbps`，UniProxy 使用上游字段 `obfs/obfs-password/up_mbps/down_mbps`。

URI 中混淆参数为 `obfs=salamander&obfs-password=...`，密码做 URL 编码。遵循官方 URI 约定，分享链接不包含带宽参数；需要带宽设置时使用 Clash/Sing-box 配置。已支持固定间隔的公网 UDP 端口跳跃：Mihomo 输出 `ports/hop-interval`，Sing-box 输出 `server_ports/hop_interval` 并省略 `server_port`；通用 URI 仅保留默认 30 秒，其它格式过滤跳跃节点。端口校验、监听端口区别和防火墙映射前提见 [Hysteria 2 端口跳跃](hysteria2-hopping.md)。Gecko 尚未提供；Hysteria 1 按要求不实现。参考 [Hysteria URI](https://v2.hysteria.network/docs/developers/URI-Scheme/) 和 [Sing-box Hysteria2](https://sing-box.sagernet.org/configuration/outbound/hysteria2/)。

## TUIC 5

```json
{
  "tuic": {
    "congestion_control": "cubic",
    "udp_relay_mode": "quic",
    "heartbeat": "10s",
    "zero_rtt_handshake": false
  }
}
```

拥塞算法支持 `bbr/cubic/new_reno`，UDP 转发支持 `native/quic`，新节点默认 BBR + Native。用户 UUID 和密码沿用 Xboard 用户 UUID。Clash、Sing-box 和 URI 保留拥塞算法与 UDP 模式，节点接口下发拥塞算法。旧库导入读取源参数；源未显式设置算法时采用参考 Xboard 的 Cubic 默认，避免错误改成新项目默认。

`heartbeat` 与 `zero_rtt_handshake` 是新增客户端设置：心跳默认 `10s`，只接受 `1s`–`86400s` 的规范整数秒字符串；0-RTT 默认关闭。Sing-box 原样输出这两个字段，Mihomo 将心跳秒数乘 1000 写入 `heartbeat-interval`，0-RTT 写入 `reduce-rtt`。设置非默认值时只输出这两种原生格式，其余格式过滤，不能省略用户设定。节点接口单独下发上游固定值 `auth_timeout: "3s"`、`heartbeat: "3s"`、`zero_rtt_handshake: false`。托管节点采用内核自身的入站默认值。当前 PHP 的 Sing-box 生成器默认请求 0-RTT，本项目默认关闭，可在客户端设置中显式开启。

Native 使用 QUIC 数据报，Quic 使用流式转发，具体取舍及客户端支持见 [Sing-box TUIC](https://sing-box.sagernet.org/configuration/outbound/tuic/) 和 [Mihomo TUIC](https://wiki.metacubex.one/config/proxies/tuic/)。面板参数不会替代节点端证书、端口和监听配置。

## SOCKS5 与 HTTP/HTTPS

两类节点使用每用户 UUID 认证，支持后台表单、严格导入、节点下发和客户端能力过滤。HTTP 与 HTTPS 共用 `http` 类型，由 TLS 开关区分；HTTP CONNECT 仅代理 TCP。格式边界和验证方法见 [基础代理](basic-proxies.md)。

## AnyTLS

支持 AnyTLS v2 的 TLS/TCP 模式，不支持 AnyTLS + Reality、WS 或 gRPC。密码使用面板用户 UUID，UniProxy / V2 `/user` 继续下发原 UUID。`/config` 下发 `protocol:anytls`、`server_name`、`tls_settings` 和 `padding_scheme`。

```json
{
  "tls": { "enabled": true, "server_name": "edge.example.com" },
  "anytls": {
    "padding_scheme": ["stop=8", "0=30-30", "1=100-400", "2=400-500,c,500-1000"]
  }
}
```

填充方案是服务端设置，留空使用节点内核默认值；客户端会通过协议握手同步，因此不把服务端方案塞进订阅的未知字段。支持 `stop=1..32`，后续包序号必须唯一且小于 stop，大小范围 `0..65535` 且下界不大于上界；第 0 包只有一个范围，其余包可使用 `c` 条件分隔。限制数组长度和单行长度，避免错误或无限填充配置。定义参考 [AnyTLS 协议](https://github.com/anytls/anytls-go/blob/main/docs/protocol.md) 与 [Sing-box 入站配置](https://sing-box.sagernet.org/configuration/inbound/anytls/)。

客户端会话设置与服务端 `padding_scheme` 分开：`idle_session_check_interval` / `idle_session_timeout` 默认均为 `30s`，接受 `1s`–`86400s` 的规范整数秒；`min_idle_session` 默认 0，范围 0–1024。Sing-box 原样输出 duration 字符串，Mihomo 输出整数秒 `idle-session-check-interval` / `idle-session-timeout` 和 `min-idle-session`。非默认会话设置仅这两种格式可以表达，其余格式过滤。Rust 公共 Node 的 `anytls` 只包含三个客户端字段，不包含服务端 padding。TLS、TUIC、AnyTLS 公共对象均拒绝未知字段、数组、null 和重复 JSON 键。

| 输出           | 支持范围                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Clash / Mihomo | 原生 `type:anytls`，密码、SNI、证书验证、ALPN、uTLS 指纹；已用官方解析器和回环传输验证                              |
| Sing-box       | 原生 `type:anytls`，TLS 参数与密码；要求 1.12+，已验证实际 TCP/UDP                                                  |
| Surge          | `anytls` 代理，密码/SNI/证书验证；显式 ALPN 使用带引号逗号列表，需要支持该 TLS 参数的客户端版本；不映射不同指纹体系 |
| Quantumult X   | `anytls=...` 资源行，`over-tls`、`tls-host`、`tls-verification` 与 UDP relay；不伪造 ALPN/uTLS 参数                 |
| Base64 URI     | 官方 `anytls://password@host:port/?sni=...&insecure=0#name`，仅标准参数                                             |

Surge 需 iOS 5.17.0+ / Mac 6.4.3+；ALPN 需 iOS 5.20.0+ / Mac 6.7.0+。Quantumult X 对照官方配置示例。上述两种 Apple 客户端没有在本环境执行，证据是官方格式文档和输出断言，不能等同于设备联调。若 AnyTLS 配置含目标格式无法表达的指纹或 ALPN，节点会被跳过并产生 warning，不丢字段后伪装为成功。参考 [Mihomo AnyTLS](https://wiki.metacubex.one/config/proxies/anytls/)、[Sing-box AnyTLS](https://sing-box.sagernet.org/configuration/outbound/anytls/)、[Surge AnyTLS](https://manual.nssurge.com/policies/anytls.html)、[Surge TLS](https://manual.nssurge.com/policies/tls.html)、[Quantumult X 官方示例](https://github.com/crossutility/Quantumult-X/blob/master/sample.conf)、[AnyTLS URI](https://github.com/anytls/anytls-go/blob/main/docs/uri_scheme.md)。

## Naive

实现 NaiveProxy 的 HTTPS / HTTP2 模式。订阅使用真正的 Sing-box `type:naive`，用户名为十进制用户 ID，密码为用户 UUID；不映射成普通 HTTP/HTTPS 代理。`tls.enabled` 必须为 true，`server_name` 可指定；禁止 `insecure`、自定义 ALPN、uTLS fingerprint、Reality 和 WS/gRPC，避免发送 Chromium TLS 实现不支持的选项。

```json
{ "tls": { "enabled": true, "server_name": "naive.example.com" } }
```

| 输出                                | 支持范围                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Sing-box                            | 1.13+ 原生 Naive outbound，要求包含 Naive/Cronet 能力的发行包；保留独立 SNI                                  |
| Base64 URI                          | `naive+https://用户ID:UUID@host:port#name`；当独立 SNI 与连接地址不一致时跳过，URI 不猜测未标准化的 SNI 参数 |
| Clash / Mihomo、Surge、Quantumult X | 当前生成器明确跳过并返回 warning，不降级为其它协议                                                           |

官方 Linux purego 发行包需要 `libcronet.so` 与 `sing-box` 同目录或处于动态库路径；只复制 sing-box 可执行文件无法运行 Naive。glibc/musl 发行包需匹配目标平台。Naive 目前只提供 TCP，不默认启用 Sing-box 特有的 UDP over TCP 扩展或 QUIC；证书必须受客户端信任。回环测试单独给测试客户端配置临时 CA，生产订阅不包含跳过验证或测试证书。参考 [Sing-box Naive](https://sing-box.sagernet.org/configuration/outbound/naive/)、[NaiveProxy](https://github.com/klzgrad/naiveproxy) 和 [Naive URI 提案与约定](https://github.com/klzgrad/naiveproxy/issues/86)。

固定 Xboard 参考版本已包含这两种节点类型及服务端配置，但其 Sing-box 生成函数没有实际处理 Naive 的分支。本实现基于官方客户端原生能力补齐该链路，不复刻这一缺失。

## iOS 与 QQ TLS 指纹

`tls.fingerprint` 新增 `ios`，对应 Mihomo 与 Sing-box 的 `HelloIOS_Auto`，不会改写成 Safari。仅适用于启用 TLS 的 VMess、VLESS、Trojan、AnyTLS；前两种原生格式保留原值，VMess/VLESS/Trojan 的通用 URI 保留 `fp`。AnyTLS URI 和没有核实等价指纹的专用格式会过滤。XHTTP 独立下载的 TLS fingerprint 同样接受 `ios`。

参考 [Mihomo 1.19.34 指纹表](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/component/tls/utls.go)、[Sing-box 1.14.6 指纹解析](https://github.com/SagerNet/sing-box/blob/v1.14.6/common/tls/utls_client.go)。

`qq` 对应 `HelloQQ_Auto`。普通 TLS 下，VMess、VLESS、Trojan、AnyTLS 均通过 Mihomo 1.19.34 和 Sing-box 1.14.6 的 TCP/UDP 通信。Mihomo 和 Sing-box 订阅保留 `qq`，支持指纹的 VMess、VLESS 和 Trojan 通用链接同样保留原值。XHTTP 独立下载连接可单独选择 QQ，Xray 和 Mihomo 已验证该连接的 TCP/UDP 通信。QQ 与主连接 ECH 或 Reality 的握手在核验内核中失败，面板在保存与导入时拒绝这两种组合。[Xboard 指纹列表](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/app/Utils/Helper.php#L223-L237) · [Xray 指纹表](https://github.com/XTLS/Xray-core/blob/v26.11.9/transport/internet/tls/tls.go#L256-L265)

## Reality 密钥

`POST /api/v2/admin/server/manage/generateKey {kind:"reality"}` 返回 `{private_key,public_key,short_id}`。原生 Web Crypto X25519 生成密钥对，Short ID 为随机 8 字节十六进制；生成操作不修改数据库节点。

Reality 公私钥必须是 32 字节的无填充 Base64URL。保存时通过 X25519 基点运算从私钥推导公钥，拒绝格式错误或不匹配的密钥对，导入工具同样验证。私钥仅用于管理员编辑和节点下发，不进入订阅、用户节点投影或审计详情。VLESS / Trojan 支持 Reality + TCP / XHTTP；Vision 仅允许 VLESS + TCP。必须指定域名 SNI 并保持证书验证；`reality_server_port` 为握手目标端口，默认 443，仅管理员和节点端可见，与节点监听端口独立。

Clash Reality 输出固定 `support-x25519mlkem768: true`，与本项目仅兼容最新版的目标一致：核验的 Xray 26.11.9 要求 ClientHello 包含相应密钥份额，Mihomo 默认的旧服务器兼容设置会令握手失败。该字段不改变公钥、Short ID 或认证校验。VMess/Trojan XHTTP、客户端过滤和原生回环说明见 [XHTTP 协议与 Reality](xhttp-protocols.md)。密钥生成底层能力参考 [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)。

## 验证

本轮使用 Sing-box 1.14.6、Mihomo 1.19.34 与共享 WASM 完成 47 组十协议与传输回环。Hysteria2 的两种客户端都实际跨过至少两个 UDP 转发端口。另完成 28 组高级 TLS 通信与 7 组拒绝、18 组协议字段通信、7 组 SOCKS/HTTP 通信与 10 组拒绝。V1/V2 配置、订阅格式过滤、密钥退出公开投影、离线导入和本地 D1 应用均经过自动化验证。历史测试的详细配置见下文及[共享模块验证](shared-wasm.md)。

`bun run test:protocols` 使用真实 workerd / D1 / KV，检查密钥生成权限、独立 X25519 推导、用户组隔离、节点字段、订阅编码、错误输入和修改后的缓存失效。Rust 单元测试覆盖 SS2022 固定派生向量和各客户端参数映射。

安装官方 Sing-box、Mihomo 及 OpenSSL 后，可以执行：

```sh
export SING_BOX_BIN=/absolute/path/to/sing-box
export MIHOMO_BIN=/absolute/path/to/mihomo
bun run test:clients
bun run test:loopback
```

配置检查使用官方 Sing-box 1.14.6 / Mihomo 1.19.34 解析器。回环测试启动临时 Sing-box 或 Mihomo 服务端、两个客户端和 TCP/UDP 回显服务；两种 SS2022 AES、Salamander 混淆、三种 TUIC 算法 × 两种 UDP 模式各与两个客户端配合，原有 18 组外，加入 AnyTLS 默认/自定义填充 × 两种客户端和 Naive 原生 HTTP2，构成 23 组协议回归；另增加 12 组 HTTPUpgrade / WS Early Data、4 组 TLS XHTTP 与 4 组明文 XHTTP，共 43 组。传输字段与客户端限制见 [传输兼容](transports.md)。AnyTLS 与原有协议验证 32 KiB TCP 和随机 UDP，Naive 验证实际 TCP，并保持证书验证。所有监听与目标限定 `127.0.0.1`，使用随机临时凭据和自签证书，退出时清理进程与目录。测试证书仅在本机使用；生产应配置可信证书并保持验证开启。这些测试不覆盖公网路由、防火墙、证书签发或任意 Xboard-Node/XrayR 版本，部署后仍需按实际节点版本联调。

`node tests/extended-protocols.mjs` 从这份建库文件初始化真实 workerd/D1，验证管理员保存、参数拒绝、V1/V2 配置与用户下发、协议筛选及缓存失效。数据库测试在已有节点、流量、在线、指标和机器绑定的基础上注入非法协议，核对整个 batch 原子回滚、外键、节点分组和缓存版本不变量；不再维护尚未发布项目的历史升级路径。

## 通用 multiplex / Brutal

VMess、VLESS、Trojan 已支持 Sing-box multiplex 的 `smux` / `yamux` / `h2mux`、填充和 TCP Brutal；后台、导入、节点下发与 Mihomo/Sing-box 订阅使用同一参数合同。其他订阅格式跳过启用线路；当前不开放 XHTTP、Vision、VLESS 新加密组合。Brutal 速率按用户方向填写，节点端方向自动反转。内核依赖、阈值约束及验证边界见 [多路复用](multiplex.md)。

本轮新增 Rust 回归覆盖 H2、iOS、AES-192-GCM、TUIC/AnyTLS 单位与持续时间边界、格式过滤及严格反序列化。`tests/protocol-fields-clients.ts` 已使用实际共享 WASM 与官方 Sing-box 1.14.6 / Mihomo 1.19.34 完成 10 组配置检查和本机 TCP/UDP：H2+iOS 4 组、AES-192-GCM 2 组、TUIC 自定义 17 秒心跳与 0-RTT 2 组、AnyTLS 17/43 秒与 7 个空闲会话+iOS 2 组。TUIC/AnyTLS 重复建立连接以检验持续可用，未测量实际 0-RTT 握手时延或会话池精确回收时间。全部使用临时凭据和证书、限定回环地址，不能等同于远端节点部署联调。
