# 客户端兼容与应用配置

订阅新增 `flag=loon|stash|surfboard|shadowrocket`，也可按 User-Agent 自动选择；两端共享 Rust WASM 生成器。用户从首页「一键订阅」复制链接、扫描二维码或导入客户端。订阅请求经过线路过滤、实时权益校验、ETag 和私有缓存。

| 格式         | 输出与限制                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loon         | 原生节点行：SS/SS2022、VMess、VLESS/Reality、Trojan、Hy2、AnyTLS；保留 TCP/WS/gRPC、SNI、ALPN、Reality 与可表达的指纹。Hy2 支持 Salamander 和下载带宽；有独立上传带宽时跳过。TUIC/Naive 跳过 |
| Stash        | JSON 格式的 YAML 配置，包含策略组与规则；支持现有核心协议，TUIC 明确 version=5、VLESS 使用 sni。Naive 跳过；支持独立 Stash YAML/JSON 模板子集，见 [模板](subscription-templates.md)          |
| Surfboard    | 原生 INI 的代理、组和规则；SS/SS2022、VMess TCP/WS、Trojan TCP、AnyTLS TCP。无法表达的 ALPN、指纹、Reality 或传输跳过                                                                        |
| Shadowrocket | Base64 URI 集合；TUIC 使用本客户端的查询凭据格式，Hy2 增加原生带宽参数，其余沿用标准协议 URI。Naive 跳过                                                                                     |

INI 参数含不可安全表达的分隔符时跳过该节点并返回 warning，不静默更改参数；WASM 额外验证 ALPN。参考 [Loon 节点格式](https://nsloon.app/en/docs/Node/)、[Stash 协议](https://stash.wiki/en/proxy-protocols/proxy-types)、[Surfboard 格式](https://getsurfboard.com/docs/ai-profile-guide/reference/) 及固定 Xboard 参考源码。这些新格式有 Rust 与 Worker 输出回归；本环境未运行对应 Apple/Android 商用客户端，不等同于设备联调。

## 自有客户端

后台 `/admin/config/system/app` 设置应用名称、说明、Logo、服务条款和隐私链接，以及 Windows/macOS/Android 版本与下载地址。更新接口 `POST /api/v2/admin/app/save` 使用 revision 防止旧页面覆盖，并记录审计。版本和下载地址可以分开填写，停顿后自动保存。下载地址使用 HTTPS。配置不接收脚本或主题，也不能开启未实现业务。

`GET /api/v2/client/app/getConfig?token=...` 与 `getVersion` 按上游路径提供应用信息、实际可用功能、注册验证设置和发行版本。必须提供有效且未封禁用户的订阅 token，不返回密码、节点密钥或用户 UUID。`getVersion` 对 `tidalab/4.0.0`、`tunnelab/4.0.0` 的 Win64/macOS 请求保留简化结构。商业模块与暂不实现的功能不出现在功能声明中。

## Tidalab 旧节点

提供 `/api/v1/server/ShadowsocksTidalab/{user,submit}` 与 `/api/v1/server/TrojanTidalab/{user,submit,config}`。鉴权使用与 UniProxy 相同的节点 token；用户权限和流量处理复用核心实现。`user` 支持 ETag，`submit` 接受 `[{user_id,u,d}]`，最多 500 人，拒绝重复用户；建议带持久 `X-Report-Id`，没有编号的重试仍无法区分新流量。

仅接受这些旧代理能表示的 TCP/原生协议，SS2022 与 WS/gRPC 明确拒绝。Trojan 配置的证书路径需要节点自己部署，API 监听只绑定 loopback。这里提供协议适配，不安装或运营节点进程。测试见 `tests/client-operations.mjs`，含客户端配置界面回归和旧接口真实 D1 去重验证。
