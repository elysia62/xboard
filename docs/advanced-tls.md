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

当前支持 VMess、VLESS、Trojan、AnyTLS。ECH 需要开启 TLS、明确的 SNI 域名、保持证书验证，并且不能与 Reality 同时开启。关闭 ECH 时清空公开配置、查询域名、私钥及私钥路径。SNI、查询域名及生成时的 public name 使用 ASCII 域名（国际化域名先转 Punycode），长度不超过 253 字节，包含至少一个点；IP、空标签和无效连字符会被拒绝。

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

这是 VLESS 协议层加密，与外层 TLS、Reality、传输方式分别配置。当前支持 `mlkem768x25519plus` 握手和单个 X25519 服务器认证密钥；握手本身包含 ML-KEM-768 与 X25519，面板只管理连接参数和认证密钥，不代理用户流量。

后台保持 Xboard 字段形状：

```json
{
  "encryption": {
    "enabled": true,
    "encryption": "mlkem768x25519plus.native.0rtt.<X25519-public-key>",
    "decryption": "mlkem768x25519plus.native.600s.<X25519-private-key>"
  }
}
```

双方的外观模式必须一致，支持 `native`、`xorpub`、`random`；客户端恢复模式为 `0rtt` 或 `1rtt`。服务器票据有效期接受 `Ns` 或 `min-maxs`，范围 0–86400 秒且最小值不大于最大值。`0s` 关闭票据恢复；单个秒数的实际随机范围由节点内核决定。私钥和公钥使用规范的 32 字节无填充 Base64URL，服务端从私钥派生公钥校验一致性。

仅 VLESS 可以启用，每个字符串最多 256 字节；关闭时两个字符串均为空。暂不接受自定义 padding、多认证密钥或 ML-KEM 认证公钥。这些高级变体会明确报错，不能导入为默认 `none`。未指定的 padding 沿用内核默认值。现有 Reality / Vision 的 TCP + TLS 限制仍保留，不能从协议文档推导出所有组合都已在本项目开放。

公开 Node 只包含 `encryption` 字符串，未开启时省略该字段，Rust 渲染模型默认 `none`；`decryption` 只进入管理员和已认证节点配置，不能进入订阅、用户投影或订阅缓存。Mihomo 输出原生 `encryption`，通用 VLESS URI 保留完整加密字段；Sing-box 1.14.6 没有对应原生选项，因此该格式会跳过这些节点。

参考 [Xray 客户端参数](https://xtls.github.io/en/config/outbounds/vless.html)、[Xray 服务端参数](https://xtls.github.io/en/config/inbounds/vless.html)、[Mihomo 1.19.34 加密解析](https://github.com/MetaCubeX/mihomo/blob/v1.19.34/transport/vless/encryption/factory.go)、[Sing-box 1.14.6 VLESS 选项](https://github.com/SagerNet/sing-box/blob/v1.14.6/option/vless.go)。

## 订阅能力和验证

| 能力                   | Clash / Mihomo        | Sing-box              | 通用 Base64 URI | 其它专用格式 |
| ---------------------- | --------------------- | --------------------- | --------------- | ------------ |
| 四协议静态 ECH         | 原生字段              | 原生字段              | 跳过            | 跳过         |
| 四协议 DNS ECH         | 有匹配 DNS 模板时生成 | 有匹配 DNS 模板时生成 | 跳过            | 跳过         |
| VLESS Encryption       | 原生字段              | 跳过                  | 保留 encryption | 跳过         |
| ECH + VLESS Encryption | 原生字段              | 跳过                  | 跳过            | 跳过         |

跳过表示本项目没有经验证的等价输出，不代表所有客户端产品都无法支持。没有兼容节点时 API 返回 422，浏览器显示空状态，不能生成降级为直连或未加密的配置。

```sh
bun run build
export SING_BOX_BIN=/absolute/path/to/sing-box
export MIHOMO_BIN=/absolute/path/to/mihomo
bun run test:advanced-tls-clients
```

测试用真实 WASM 生成配置，再执行官方内核解析和本机 TCP / UDP 通信。覆盖四种协议的静态 ECH × 两种客户端、Chrome 指纹 ECH × 两种客户端、本机 HTTPS DNS 记录查询 × 两种客户端、VLESS 三种外观 × 两种恢复模式，以及 VLESS 加密与 ECH 组合。0-RTT 场景重复建立连接，验证开启票据恢复设置后的连续传输；测试不测量实际握手 RTT。另有 ECH 服务端拒绝时不能静默降级的检查。

所有监听、DNS 请求和目的地址限定 `127.0.0.1`，证书和凭据临时生成；客户端显式信任临时证书，证书验证始终开启。测试不会连接公网代理、修改系统 TUN 或发送真实邮件。真实节点端需要支持相应功能，本机验证不能替代具体 Xboard-Node/XrayR 版本、公网 DNS 或 CDN 的部署联调。
