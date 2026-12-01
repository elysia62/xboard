# 兼容性范围

参考基线为 Xboard `d826a3b32f73bde24acce2a3ab033c6538ce121d`，当前上游使用统一 `v2_server` 与 `prices` 周期字段。这里提供路径、参数与业务语义的适配，不宣称所有 Xboard-Node / XrayR 版本无需修改即可运行。

## 订阅格式

| 格式                                    | 当前输出                                                              | 限制                                                                              |
| --------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Clash / Mihomo                          | 结构化 JSON（合法 YAML 1.2 子集）、代理列表、select 组、MATCH 规则    | 目标为支持新协议的 Mihomo / Clash Meta；原始旧 Clash 不支持全部协议               |
| Sing-box                                | JSON，mixed inbound、selector / direct outbound、代理和 final 路由    | 核心 outbound 字段与受校验的 JSON 规则模板                                        |
| Surge                                   | INI 完整配置，SS / Trojan / AnyTLS / SOCKS5 / HTTP、策略组与 FINAL    | 按协议和 TLS 能力过滤；支持 Surge INI/JSON 模板子集                               |
| Quantumult X                            | Base64 原生节点资源列表，SS / Trojan / VMess / AnyTLS / SOCKS5 / HTTP | 不支持 gRPC / Reality；不是带 `[server_local]` 的完整配置                         |
| Shadowsocks SIP008                      | 经典 AEAD + v2ray-plugin 的 JSON 订阅、持久 UUID 和实时用量           | 具体字段与限制见 [SIP008](sip008.md)                                              |
| Loon / Stash / Surfboard / Shadowrocket | 对应客户端原生配置或节点资源                                          | 协议矩阵及参数边界见 [客户端兼容](client-operations.md)                           |
| Base64 URI                              | URI 列表整体 Base64                                                   | VMess、VLESS、Trojan、SS、Hysteria2、TUIC、AnyTLS、Naive、明文 SOCKS5、HTTP/HTTPS |

所有格式支持名称 / 标签 include、exclude 和协议过滤。被客户端能力过滤的节点数通过 `X-Subscription-Skipped` 返回。协议装配使用序列化器、字段验证、URI 编码和稳定 ID 标签，避免节点名称注入配置或重名冲突。

没有匹配且兼容的节点时，订阅接口返回 422；浏览器显示空状态并禁止下载，不生成默认直连配置。原生 Shadowsocks 不支持额外 TLS / 传输插件；Vision flow 仅允许用于 VLESS + TCP + TLS。

VLESS Reality 使用安全配置组合，不是独立代理协议。私钥只进入受认证的节点配置和管理员编辑接口；订阅与用户节点列表只包含公钥、short ID 等客户端字段。Shadowsocks 支持 `aes-128-gcm`、`aes-256-gcm`、`chacha20-ietf-poly1305`，以及 SS2022 AES-128 / AES-256 多用户密钥派生；Surge / Quantumult X 跳过 SS2022。Hysteria2 支持 Salamander 和配置文件带宽参数，TUIC 5 支持三种拥塞算法与两种 UDP 模式。具体参数、旧库密钥恢复与限制见 [协议说明](protocols.md)。

`test:clients` 使用官方 Sing-box / Mihomo 检查十种协议的配置，`test:loopback` 覆盖本机通信，`test:basic-proxies-clients` 覆盖 SOCKS5 与 HTTP/HTTPS、密码和证书拒绝场景。早期客户端通信统计只作为历史证据；当前验证见 [单一 WASM 与协议范围](shared-wasm.md)。传输和客户端可表达性仍有边界，见 [传输兼容](transports.md) 和 [XHTTP 协议组合](xhttp-protocols.md)。

## UniProxy

保留 `/api/v1/server/UniProxy/{config,user,push,alive,alivelist,status}` 及 `token / node_id / node_type` 的路径和参数风格。配置与用户列表返回 ETag；用户下发遵守权限组、封禁、有效期与流量配额。成功拉取（含 304）更新心跳，闲置节点正常通信时仍可显示在线。

旧节点上报的流量是增量而不是累计计数。原协议没有唯一报告编号，所以无法区分“网络重试同一报告”和“下一次恰好相同的流量”。提供 `X-Report-Id` 扩展后才能准确去重，节点需要为每批生成持久标识并在重试时保持不变。

旧增量报文没有采样起止时间或账期标识，跨重置点延迟到达的流量计入接收时的当前账期；需要精确归属时应扩展报告的账期字段。已经入账的旧报告在重置后重放仍会被去重，不会再次扣除新账期流量。

在线统计按不同节点上报的 IP 去重，最近 180 秒有效。同 NAT 下多设备共享 IP，单设备也可能使用多个 IP，因此这个值不是物理设备数。面板下发 `device_limit`，节点负责本地连接限制；跨地域严格准入需要另行设计租约 / 协调服务。

## API 与数据差异

逐项业务状态与固定上游合同对照见 [对齐核查](xboard-alignment.md)。套餐容量与管理员完整权益编辑已实现，分别见 [容量](plan-capacity.md) 和 [权益管理](user-service.md)。节点 V2 HTTP 与机器 / WebSocket 模式的边界见 [节点 V2](node-v2.md)。

- 管理路径固定 `/api/v2/admin`，尚未实现上游动态 secure_path。
- 订阅 token 为随机 64 位十六进制字符串；API session 与节点 token 使用独立凭据。
- 登录支持本项目 Argon2id，以及受参数上限约束的旧 bcrypt；迁移预检列出需密码恢复的账户。
- 用户改密 / 安全重置等修改使用 POST，不复制上游部分 GET 写操作。
- 套餐由管理员分配；用户用优惠码续已有同套餐。邀请、购买与支付接口没有实现。
- 重置支持按月、按年、每月 1 日、每年 1 月 1 日、不重置及套餐跟随系统默认。日历统一 UTC；策略随授予的权益保存，修改设置不追溯改变当前权益，见 [流量重置](traffic-reset.md)。
- 公告和多语言知识库支持 Markdown 编辑与阅读，不执行原始 HTML 和插件钩子。身份邮件使用固定文案；自动到期/流量提醒、管理员邮件群发、工单、附件及可编辑邮件模板按当前要求不实现，新库不创建其历史结构。
- 支持当前 Xboard 的显式 JSON 数据导入；不含任意 MySQL dump 自动转换、Telegram 和完整上游礼品卡奖励。

扩展时应以固定上游 commit、可复现请求 / 响应样本和数据库回归测试声明兼容范围。

业务只包含分配套餐和兑换续费码。续期码使用上游 gift-card 路径但仅支持现有同套餐的有效期奖励，合同见 [分配与续费](managed-service.md)。AnyTLS 支持原有五种格式及新增客户端格式的可表达参数，padding_scheme 仅在节点侧下发；新增客户端的限制见 [客户端兼容](client-operations.md)。

Shadowsocks 的 v2ray-plugin WebSocket/WSS 已贯通 Mihomo、Sing-box 和通用 URI；其它订阅格式明确过滤。UDP 不经过此传输封装，完整字段、导入约束和本机验证见 [SIP003](sip003.md)。

SOCKS5、HTTP/HTTPS 字段与格式过滤见 [基础代理](basic-proxies.md)。HTTP CONNECT 只代理 TCP。Sing-box 的 SOCKS 无原生 TLS 字段，此组合会被过滤。SOCKS over TLS 的原生 UDP 数据报不因控制连接启用 TLS 而加密。用户页面的协议筛选同时应用到 `types` 查询参数与本机 WASM 预览。

Naive 输出原生 Sing-box outbound 或可表达的 naive+https URI；Mihomo、Surge 和 Quantumult X 会过滤，独立 SNI 不能丢弃。Naive 的运行时要求见 [协议参数](protocols.md#naive)。
