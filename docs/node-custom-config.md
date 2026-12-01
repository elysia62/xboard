# 节点自定义出站、路由与证书

配置存放在 `protocol_settings.node`，复用节点保存事务、版本号、父子线路继承与复制逻辑。后台「节点出站、路由与证书」编辑器先应用 JSON，再保存节点；尚未应用的草稿会锁住保存按钮。配置仅进入管理员接口和通过认证的节点配置，用户节点列表、订阅、前端订阅预览及公开缓存不包含这些字段。

## 内核声明与出站

默认值为：

```json
{
  "kernel_type": "",
  "custom_outbounds": [],
  "custom_routes": [],
  "cert_config": null
}
```

填写出站或路由时，`kernel_type` 必须为 `singbox` 或 `xray`。这是参数语法及目标内核的声明，部署时须与节点本地配置匹配；不是远程切换内核功能。Xboard-Node 启动时根据本地配置创建内核实例，见 [Service](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/service/service.go)。

出站外壳遵循节点接口 `{tag, protocol, settings, proxy_tag?}`，但 `settings` 不跨内核通用。Sing-box 将 settings 展开到原生出站顶层，Xray 将其置于原生 `settings` 中；Xray 的 `streamSettings` 等同级配置不在此接口能力内。实现依据见 [Sing-box 构造器](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/kernel/singbox/config.go)、[Xray 构造器](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/kernel/xray/config.go) 和 [节点接口类型](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/panel/types.go)。

示例为 Sing-box SOCKS 出站与域名分流：

```json
{
  "kernel_type": "singbox",
  "custom_outbounds": [
    {
      "tag": "egress",
      "protocol": "socks",
      "settings": { "server": "127.0.0.1", "server_port": 1080, "version": "5" }
    }
  ],
  "custom_routes": [{ "domain_suffix": ["example.com"], "outbound": "egress" }],
  "cert_config": null
}
```

出站协议限制在项目支持范围内，并排除目标内核不支持或当前外壳无法表达的类型。Xray 自定义出站暂不接受 `hysteria2`（原生协议名为 `hysteria`，现有外壳不转换），也不接受 AnyTLS、TUIC、Naive。标签必须唯一，不得覆盖 direct/block/dns-out/api 等保留标签。Sing-box 链式出站使用 `settings.detour`，Xray 使用外壳 `proxy_tag`；引用必须在当前面板配置中存在，拒绝自环和循环。原生 settings 不得覆盖外壳字段。

配置最多 64 个出站、128 条规则，总 JSON 最多 64 KiB，原生 JSON 嵌套深度最多 8。settings 仅做结构、资源上限及已知冲突校验，并没有在面板内嵌完整内核解析器；未知协议参数的有效性仍须由所选版本的节点内核验证。节点本地出站与面板出站的标签冲突也只能在完整配置合并后发现。

## 路由

`custom_routes` 是目标内核的原生规则，不是跨内核 `custom_route_rules`。本项目开放域名、IP/CIDR、端口、网络与来源地址的明确子集；目标须引用已声明出站或 direct/block，拒绝未支持字段及空匹配条件。多个匹配字段的组合按各内核原生语义执行。

列表顺序保留。核查的 Xboard-Node 将原生自定义规则置于内置私网阻断及普通面板 `route_ids` 规则之前；节点本地 custom_config 仍可能覆盖或优先于面板规则。规则只能访问需要明确放行的网络，部署时须结合完整节点配置核查。更复杂的逻辑规则、正则、规则集和结构化 `custom_route_rules` 不在当前子集内。

## 证书

证书对象按模式严格校验，不能残留其他模式字段：

| `cert_mode` | 字段                                         |
| ----------- | -------------------------------------------- |
| `self`      | `domain`                                     |
| `file`      | `cert_file`、`key_file`，节点上的绝对路径    |
| `content`   | `cert_content`、`key_content`，PEM 内容      |
| `http`      | `domain`、`email`、`http_port`（默认 80）    |
| `dns`       | `domain`、`email`、`dns_provider`、`dns_env` |
| `none`      | 无其他字段，仅用于不需要普通 TLS 证书的配置  |

`null` 表示面板不管理证书。文件路径由节点读取，Worker 不读取节点文件；PEM 检查仅验证外形，不验证 X.509、私钥配对、域名或有效期。TLS/Reality 与证书模式之间的明显冲突会在保存前拒绝。

DNS 当前仅支持 `cloudflare`，`dns_env` 从 `CLOUDFLARE_DNS_API_TOKEN`、`CF_API_TOKEN`、`CLOUDFLARE_API_TOKEN` 中选一个填写。对应读取逻辑见 [Cloudflare provider](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/cert/dnsproviders/cloudflare.go)。HTTP-01 必须确保公网验证流量能到达节点的验证端口；面板不签发证书、不安装 DNS 插件，也不检查 DNS 凭据是否可用。

面板证书配置在节点整体替换本地证书配置，仅保留本地证书目录。改回 null 仅停止下发，不能承诺热恢复本地配置或撤销已加载证书；需恢复节点本地配置并重启验证。当前节点的 none 分支不主动清除所有已加载证书状态，自签模式还可能复用持久化证书，改域名后需在节点确认实际证书。依据见 [证书管理器](https://github.com/cedar2025/Xboard-Node/blob/dev/internal/cert/cert.go)。

这些凭据与现有节点私钥一样保存在受保护的数据库配置和备份中；复制节点也会复制证书、DNS 和出站凭据，副本默认禁用。管理员需按副本的目标端点调整。审计记录不保存这些明文。

## 导入与验证边界

Xboard JSON 导入读取节点顶层 `kernel_type`、`custom_outbounds`、`custom_routes`、`cert_config`，转换到 `protocol_settings.node`；数组/对象 JSON 列可解码，空字段转换成默认值。包含原生配置但缺少目标内核时拒绝导入，不猜测内核。非空 `custom_route_rules`、`kernel_log_level` 或错误混入目标合同的 `protocol_settings.node` 也会拒绝；`--allow-unmapped` 不能绕过。

UniProxy、V2 及共用配置生成器的 WebSocket 下发采用相同顶层字段。空列表和 `cert_config:null` 会明确下发，HTTP ETag 随配置内容改变。Tidalab 接口不能表达这些参数，明确拒绝相应节点，防止静默遗漏。

测试入口为 `test:node-config-contracts`、`test:node-config`、`test:node-config-browser` 和 `test:import`。浏览器套件已纳入 CI，覆盖草稿锁定、JSON 错误不回显凭据、取消编辑保留配置和移动端清空。

本轮通过 23 项有效输入、127 项拒绝场景和 16 种协议组合、类型检查、前后台/Worker 构建、Schema、产物预检和共享 WASM 一致性校验。导入器在 Wrangler 应用之前的完整离线段通过，包含 12 项新配置拒绝与敏感字段隔离；节点运营、多路复用和客户端接口离线回归通过。V2 独立套件启动真实 Miniflare 时因沙箱禁止监听端口而中止。

新增节点配置接口套件的离线验证通过，覆盖 Sing-box/Xray 的 V1/V2 下发、用户与分组隔离、订阅/审计不含私有字段、父子继承、独立禁用复制、12 项无效修改不落库、证书变更与清空、旧节点接口能力保护。节点私有配置变化会改变节点 ETag，用户订阅内容未变化时仍返回原有 ETag。

真实 Cloudflare 运行时、浏览器、节点内核解析、证书签发/热更新与网络通信须在具备相应环境时验收；Node + SQLite/Map 绑定的离线补充验证不等于这些运行验收。
