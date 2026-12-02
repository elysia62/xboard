# SS2022 ChaCha20 支持边界

核查日期：2026-12-02；Xboard-Node 固定在 `0a29338e1f102a462363ce3527417029f89bab28`。当前项目继续拒绝 `2022-blake3-chacha20-poly1305`，原因是它不能直接接入现有单端口多用户身份链。此结论针对本项目使用的 Sing-box、Mihomo 和 Xboard-Node 实现组合，不表示 ChaCha20 本身不可用，也不影响已支持的经典 AEAD `chacha20-ietf-poly1305`。

## 协议与实现证据

[SIP022](https://shadowsocks.org/doc/sip022.html) 定义了可选的 SS2022 ChaCha 方法：TCP 替换 AEAD 算法，UDP 使用不同的数据包构造。[SIP023](https://shadowsocks.org/doc/sip023.html) 的单端口多用户机制则使用 AES 身份头：服务器身份密钥处理用户密钥哈希，定位具体用户。客户端密码中的 `server_key:user_key` 因此具有协议含义，不能只把 AES 方法名替换成 ChaCha20。

官方文档列出某个加密方法，只证明存在该方法，不能据此推断它支持所有入站模式。实际调用链如下：

| 层级                | 核查结果                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sing-box 多用户入站 | `newMultiInbound` 对 SS2022 调用 `NewMultiServiceWithPassword`，不是单用户服务。见 [入站源码](https://github.com/SagerNet/sing-box/blob/testing/protocol/shadowsocks/inbound_multi.go)。                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 多用户加解密库      | `sing-shadowsocks v0.2.8` 的 `NewMultiService` 只接受 `2022-blake3-aes-128-gcm` / `2022-blake3-aes-256-gcm`，其它方法返回错误。见 [固定版本源码](https://github.com/SagerNet/sing-shadowsocks/blob/v0.2.8/shadowaead_2022/service_multi.go)。                                                                                                                                                                                                                                                                                                                                                                                                    |
| Sing-box 客户端     | 当前出站使用 `sing-shadowsocks2`；其 ChaCha20 分支遇到多个 PSK 返回 `ErrNoEIH`。见 [出站入口](https://github.com/SagerNet/sing-box/blob/testing/protocol/shadowsocks/outbound.go) 和 [方法实现](https://github.com/SagerNet/sing-shadowsocks2/blob/dev/shadowaead_2022/method.go)。                                                                                                                                                                                                                                                                                                                                                              |
| Mihomo 客户端       | 出站使用 MetaCubeX 的 `sing-shadowsocks2`，ChaCha20 分支同样拒绝多个 PSK。见 [出站入口](https://github.com/MetaCubeX/mihomo/blob/Meta/adapter/outbound/shadowsocks.go) 和 [方法实现](https://github.com/MetaCubeX/sing-shadowsocks2/blob/dev/shadowaead_2022/method.go)。                                                                                                                                                                                                                                                                                                                                                                        |
| Xboard-Node         | 配置构造器列出 ChaCha20，但仍输出服务器密钥及整个用户列表；这不是成功互通证据。其 Sing-box 依赖固定到 `cedar2025/sing-box@2e665cb7e295`，该版本多用户入站仍使用上面的 `sing-shadowsocks` 路径。见 [节点配置](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/internal/kernel/singbox/config.go)、[依赖锁定](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/go.mod)、[固定内核入站](https://github.com/cedar2025/sing-box/blob/2e665cb7e295/protocol/shadowsocks/inbound_multi.go) 及 [内核依赖](https://github.com/cedar2025/sing-box/blob/2e665cb7e295/go.mod)。 |

Xboard-Node 的 Xray 配置构造器也明确注释 ChaCha20 仅支持单用户，但仍走统一 SS2022 配置分支；不能把这个分支当成已验收的多用户能力。[Xray 配置源码](https://github.com/cedar2025/Xboard-Node/blob/0a29338e1f102a462363ce3527417029f89bab28/internal/kernel/xray/config.go)

以上可变分支链接用于定位核查内容，后续升级应重新核查；固定版本的多用户构造函数是本次结论的直接证据。本轮完成源码与协议核查，未执行外部节点或原生客户端网络验收。

## 对本项目的影响

现有实现从每个用户 UUID 派生用户密钥，并向订阅输出服务器密钥与用户密钥的组合。节点依据用户身份执行授权、撤销、限额和流量归属；相关逻辑见 [密钥工具](../crates/xboard-core/src/protocol.rs)、[订阅生成](../crates/xboard-core/src/subscription.rs) 和 [节点用户接口](../apps/api/src/modules/node-agent.ts)。

只扩展 cipher 枚举会让客户端拒绝双密钥配置，且节点多用户入站不能建立。若改成所有用户共用一个服务器 PSK，服务端就没有这些用户的独立身份，无法保留当前的撤销和计量语义。若仅输出每用户密钥而仍让所有人连接同一单用户入站，其余用户也无法通过认证。

因此保存、导入和 Rust/WASM 公共输入应继续明确拒绝 SS2022 ChaCha20；现有 Rust 测试已覆盖拒绝该方法。不能通过 `--allow-unmapped`、改成共享密码或静默降级成另一种加密算法绕过。

## 将来真正支持所需的设计

可评估独立的“每用户端点”模式：每个 `(node_id, user_id)` 分配独立监听端点及密码，使用单用户 ChaCha20 入站。它需要至少完成以下设计后才能开放：

1. 持久保存用户绑定、端口分配、凭据版本和随机 32 字节 PSK；客户端只收到自己的单个 PSK，不使用 `server_key:user_key`。UUID 可继续作为管理身份，但不能直接充当字符串密码。
2. 节点按用户创建、更新和删除独立入站；到期、封禁、套餐变更和凭据轮换必须同步撤销对应端点与现存会话。当前 Xboard-Node 的单节点统一监听端口合同需要扩展。
3. 用户订阅解析到自己的公网端口，父子入口、缓存、端口回收与防火墙映射保持一致；入站标识准确映射回用户 ID，维持现有原始流量、倍率及报告去重。
4. 用两名用户同时验证 TCP/UDP、交叉凭据拒绝、单用户撤销、端口复用隔离、节点重启和独立流量归属。两种目标客户端及实际节点内核都通过后，才宣称支持。

这是另一套端点生命周期功能，不是当前加密方法列表的小幅扩展。当前多用户场景继续使用两种 SS2022 AES 方法；不引入自行设计的 ChaCha 身份扩展或试解密用户选择机制。
