# ECH 与 VLESS Encryption

此实现参考固定的 [Xboard d826a3b](https://github.com/cedar2025/Xboard/tree/d826a3b32f73bde24acce2a3ab033c6538ce121d) 字段，并以官方 Mihomo 1.19.34、Sing-box 1.14.6 的实际行为验证订阅。HY1 按当前要求不实现。

## ECH

ECH 加密 TLS ClientHello 中的内部服务器名称。它仍需要正常的 TLS 证书、服务器支持和客户端验证；开启 ECH 不会替代证书签发或授权。

后台的规范结构：

```json
{
  "tls": {
    "enabled": true,
    "server_name": "service.example.com",
    "insecure": false,
    "ech": {
      "enabled": true,
      "config": "-----BEGIN ECH CONFIGS-----\n...\n-----END ECH CONFIGS-----",
      "query_server_name": ""
    }
  },
  "ech_private_key": "-----BEGIN ECH KEYS-----\n...\n-----END ECH KEYS-----"
}
```

当前支持 VMess、VLESS、Trojan、AnyTLS、Hysteria2、TUIC 5 和 HTTPS CONNECT。ECH 需要开启 TLS、明确的 SNI 域名、保持证书验证，并且不能与 Reality 同时开启。关闭 ECH 时清空公开配置、查询域名、私钥及私钥路径。SNI、查询域名及生成时的 public name 使用 ASCII 域名（国际化域名先转 Punycode），长度不超过 253 字节，包含至少一个点；IP、空标签和无效连字符会被拒绝。

公开 `config` 接受 PEM 或标准 Base64 ECHConfigList，保存为规范 PEM；长度最多 16 KiB。Rust 校验整个二进制结构、所有长度、唯一 config ID、`fe0d` 版本、X25519 KEM、公钥、HKDF-SHA256 与 AES-128-GCM / AES-256-GCM / ChaCha20Poly1305 套件。最多 8 项，拒绝未知版本、未知套件、非空扩展和尾随数据；不会以“客户端可能忽略”为由放行不支持的配置。

私钥使用最多 16 KiB 的 `ECH KEYS` PEM，每条包含 32 字节 X25519 私钥和对应的公开 config。Rust 从私钥计算公钥并与配置比较；静态公开列表和私钥列表必须完整配对，支持同时保存多个 config 进行轮换。生成操作由宿主提供安全随机字节，Rust 组装上游兼容的二进制结构和 PEM，默认包含 AES-128-GCM、ChaCha20Poly1305 两种套件。

私钥只进入管理员编辑、保存及已认证的节点配置；订阅、用户节点投影和浏览器 WASM 的 Node 模型只包含公开 ECH 字段。浏览器构建不导出生成或验证私钥的函数。公开格式规范化可在浏览器执行，完整密钥配对校验由服务端 WASM 执行。

也可以用 `protocol_settings.ech_key_path` 指定节点已有的 ECH 私钥文件，代替 `ech_private_key`。两者互斥；路径必须是绝对文件路径，最长 4096 字符，不含控制字符或 `.`/`..` 路径段。V1/V2/机器节点接口映射到 `tls_settings.ech.key_path`，用户列表、订阅与浏览器预览不包含路径。面板不能读取远端文件，因此只能校验路径形式，文件内容与配对由节点检查。公开 `config` 仍需内联或由 DNS 提供；不接受不能跨设备使用的 `config_path`。

### 静态配置和 DNS 查询

静态模式同时提供 `config` 与对应私钥内容或节点私钥文件路径，订阅可独立于 DNS 模板使用。Mihomo 使用 Base64 的 `ech-opts.config`；Sing-box 使用 `tls.ech.config` 的 PEM 数组。标准 TLS 指纹设置仍保留；本机验证包含 Chrome uTLS 与 ECH 同时开启。

DNS 模式把 `config` 留空，客户端通过 HTTPS DNS 记录获取 ECHConfigList。`query_server_name` 非空时覆盖查询名称，否则使用 SNI。私钥可留空，供外部 TLS 终止端管理；如果填入私钥，仍会验证其内含公开结构和配对。面板不会查询或修改远端 DNS，记录内容及实际终止端配置由管理员保持一致。

DNS 模式必须配合启用的订阅模板：

- Mihomo 模板需要 `dns.enable: true` 和非空 `dns.nameserver`。
- Sing-box 模板需要 `route.default_domain_resolver` 指向已定义的 `udp`、`tcp`、`tls` 或 `https` DNS 服务。不能使用 `fakeip`；本项目也不采用依赖操作系统行为的 `local` 作为 ECH 查询服务。模板既有规则要求该解析链直连，避免通过尚未完成 ECH 的代理循环解析。

缺少上述配置时，生成器跳过 DNS ECH 节点并返回 warning。静态配置不会受此限制。域名必须发布有效 HTTPS ECH 记录，解析器也必须能返回这类记录；配置检查不能证明外部 DNS 的实际状态。

原生客户端说明：[Sing-box TLS/ECH](https://sing-box.sagernet.org/configuration/shared/tls/)、[Mihomo ECH](https://wiki.metacubex.one/en/config/proxies/tls/)、[Sing-box 1.14.6 ECH 实现](https://github.com/SagerNet/sing-box/blob/v1.14.6/common/tls/ech.go)。

## VLESS Encryption

VLESS 协议层加密与外层 TLS、Reality、传输方式分别配置。`mlkem768x25519plus` 握手包含 ML-KEM-768 与 X25519。面板支持由 1–8 对 X25519 或 ML-KEM-768 密钥组成的服务器认证链，两种密钥可以混排。

以下示例配置两对密钥和不同的双向填充，尖括号内应替换为实际密钥。

```json
{
  "encryption": {
    "enabled": true,
    "encryption": "mlkem768x25519plus.native.0rtt.100-80-120.100-1-5.<public-key-1>.<public-key-2>",
    "decryption": "mlkem768x25519plus.native.600s.100-160-320.<private-key-1>.<private-key-2>"
  }
}
```

双方的外观模式必须一致，可选 `native`、`xorpub`、`random`。客户端恢复模式为 `0rtt` 或 `1rtt`。服务器票据有效期接受 `Ns` 或 `min-maxs`，范围 0–86400 秒且最小值不大于最大值。`0s` 关闭票据恢复。所有认证密钥采用无填充 Base64URL 编码。X25519 公钥和私钥均为 32 字节。ML-KEM-768 客户端使用 1184 字节封装公钥，服务端使用 64 字节种子 `d || z`。握手按顺序使用整条链，保存和导入时逐一从服务端私钥推导同位置的公钥。复制节点时重新生成所有密钥对，保留两端的填充、外观和票据设置。

客户端和服务端可分别省略填充以采用内核默认值，也可在首个密钥前填写最多 16 个点号分隔的 `概率-最小值-最大值` 段。各段交替表示长度（字节）和延迟（毫秒），最后一段可以是延迟。概率取 0–100，首段必须为 100 且最小长度至少 35 字节。所有长度段的最大值之和最多 65553 字节。面板限制每个延迟段最多 60000 毫秒，每个完整配置串最多 16384 个 ASCII 字节，可容纳八个 ML-KEM-768 公钥和填充。[Xray 配置解析](https://github.com/XTLS/Xray-core/blob/v26.11.9/infra/conf/vless.go) · [Mihomo 加密解析](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/transport/vless/encryption/factory.go)

公开 Node 只包含 `encryption` 字符串，未开启时省略该字段，Rust 渲染模型默认 `none`；`decryption` 只进入管理员和已认证节点配置，不能进入订阅、用户投影或订阅缓存。Mihomo 输出原生 `encryption`，通用 VLESS URI 保留完整加密字段；Sing-box 1.14.6 没有对应原生选项，因此该格式会跳过这些节点。

参考 [Xray 客户端参数](https://xtls.github.io/en/config/outbounds/vless.html)、[Xray 服务端参数](https://xtls.github.io/en/config/inbounds/vless.html)、[Mihomo 1.19.34 加密解析](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/transport/vless/encryption/factory.go)、[Sing-box 1.14.6 VLESS 选项](https://github.com/SagerNet/sing-box/blob/v1.14.6/option/vless.go)。

## 订阅能力和验证

| 能力                                         | Clash / Mihomo                  | Sing-box                        | 通用 Base64 URI | 其它专用格式 |
| -------------------------------------------- | ------------------------------- | ------------------------------- | --------------- | ------------ |
| VMess/VLESS/Trojan/AnyTLS/Hysteria2 静态 ECH | 原生字段                        | 原生字段                        | 跳过            | 跳过         |
| TUIC 5、HTTPS CONNECT 静态 ECH               | 跳过                            | 原生字段                        | 跳过            | 跳过         |
| DNS ECH                                      | 上述支持协议须有可用的 DNS 模板 | 上述支持协议须有可用的 DNS 模板 | 跳过            | 跳过         |
| VLESS Encryption                             | 原生字段                        | 跳过                            | 保留 encryption | 跳过         |
| ECH + VLESS Encryption                       | 原生字段                        | 跳过                            | 跳过            | 跳过         |

Mihomo 的 HTTP 出站没有 ECH 参数。TUIC 的出站构造器会解析 ECH 设置，但拨号时没有应用这些参数。Naive/Cronet 的反向测试使用同时对内部域名和公开域名有效的证书，关闭服务端 ECH 后仍有 TCP 数据到达回显端，面板因此拒绝 Naive 与 ECH 的组合。[Mihomo HTTP](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/http.go) · [Mihomo TUIC](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/adapter/outbound/tuic.go) · [Sing-box Naive 的 ECH 选项](https://github.com/SagerNet/sing-box/blob/v1.14.6/protocol/naive/outbound.go#L149-L205)

跳过表示本项目没有经验证的等价输出，不代表所有客户端产品都无法支持。没有兼容节点时 API 返回 422，浏览器显示空状态，不能生成降级为直连或未加密的配置。

```sh
bun run build
export SING_BOX_BIN=/absolute/path/to/sing-box
export MIHOMO_BIN=/absolute/path/to/mihomo
bun run test:advanced-tls-clients
```

真实 WASM 与官方内核通过 28 组本机通信、6 组 ECH 拒绝和 1 组混合密钥错序拒绝测试。七种协议均验证静态 ECH。HTTPS CONNECT 检查 TCP，其余检查 TCP 和 UDP。另覆盖 Chrome 指纹 ECH、本地 HTTPS DNS 记录、VLESS 三种外观与两种恢复模式，以及 ECH 和 VLESS 组合。Mihomo 在 2 对密钥时验证客户端单侧填充，在 3 对时验证服务端单侧填充，在 8 对时验证两端独立填充和末段延迟。纯 ML-KEM-768 与 X25519 / ML-KEM-768 / X25519 混合链均通过真实通信。7 组 0-RTT 重连的回显端均在客户端收到服务端响应前读到应用数据。

所有监听、DNS 请求和目的地址限定 `127.0.0.1`，证书和凭据临时生成；客户端显式信任临时证书，证书验证始终开启。测试不会连接公网代理、修改系统 TUN 或发送真实邮件。真实节点端需要支持相应功能，本机验证不能替代具体 Xboard-Node/XrayR 版本、公网 DNS 或 CDN 的部署联调。
