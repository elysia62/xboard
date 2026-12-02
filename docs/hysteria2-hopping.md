# Hysteria 2 端口跳跃

管理端 Hysteria2 表单和高级 JSON 支持公网 UDP 端口跳跃。协议仍使用同一份共享 Rust/WASM 生成订阅。

```json
{
  "type": "hysteria2",
  "port": 443,
  "server_port": 8443,
  "protocol_settings": {
    "tls": { "enabled": true, "server_name": "hy.example.com" },
    "hysteria2": {
      "ports": "443,20000-21000",
      "hop_interval": 30
    }
  }
}
```

`port` 保留普通公网连接端口，`server_port` 是节点实际的单个监听端口。`hysteria2.ports` 是客户端尝试连接的公网端口集合；开启后，支持跳跃的原生配置用该集合选择连接端口。节点 API 仍只下发 `server_port`，不会把跳跃集合当成监听配置。

管理员必须先在节点主机或网关配置 UDP 转发：例中公网 `443` 和 `20000–21000` 均需映射到同一服务的 `8443`。面板不配置系统防火墙。子节点继承父节点的跳跃配置，因此每个别名入口地址都需要对应的映射。实施方式参见 [Hysteria 官方端口跳跃说明](https://v2.hysteria.network/docs/advanced/Port-Hopping/)。

## 校验与默认值

`ports` 是逗号分隔的单端口或连字符范围，例如 `443,20000-21000`。端口必须为 `1–65535`，至少包含两个不同端口，最多 32 段、383 个字符。保存和输出按端口从小到大排列；拒绝前导零、空白、空项、倒序、重复或重叠。范围首尾都包含在集合中。空字符串关闭跳跃。

`hop_interval` 为固定整数秒，默认 30，接受 `5–86400`；上限是本项目约束。关闭跳跃时必须恢复默认 30，表单会自动恢复。暂不提供随机最小/最大间隔或 Gecko 混淆，未知字段不会作为已支持参数静默丢弃。

## 客户端格式

| 输出                                                              | 端口与间隔                                                        | 边界                                                        |
| ----------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------- |
| Clash / Mihomo                                                    | `ports: "443,20000-21000"`、`hop-interval: 30`                    | 支持当前 Mihomo；旧 Clash 核心的 Hysteria2 能力不在支持范围 |
| Sing-box                                                          | `server_ports: ["443:443", "20000:21000"]`、`hop_interval: "30s"` | 省略互斥的 `server_port`；字段自 Sing-box 1.11 提供         |
| 通用 Base64 URI                                                   | `hysteria2://凭据@主机:443,20000-21000?...`                       | 仅固定默认 30 秒；IPv6 主机使用方括号                       |
| Stash、Shadowrocket、Surge、Surfboard、Quantumult X、Loon、SIP008 | 过滤启用跳跃的节点                                                | 不猜测客户端私有字段，也不降级为单端口                      |

Sing-box 1.14.6 要求 `server_ports` 的每个元素都有起止边界，例 `443:443`。裸单端口 `"443"` 会让官方 `sing-box check` 报 `bad port range: 443`。Mihomo 与 URI 仍按各自语法输出 `443`。[Sing-box Hysteria2 客户端](https://github.com/SagerNet/sing-quic/blob/6fa4bb84d0bd/hysteria2/client.go#L141-L148)

原生配置字段依据 [Mihomo Hysteria2](https://wiki.metacubex.one/en/config/proxies/hysteria2/) 和 [Sing-box Hysteria2](https://sing-box.sagernet.org/configuration/outbound/hysteria2/)。[官方 URI 规范](https://v2.hysteria.network/docs/developers/URI-Scheme/) 允许多端口地址，但没有跳跃间隔参数，因此非默认间隔无法用通用 URI 保真表达；此时生成器返回跳过警告。带宽仍沿用现有原生配置能力，URI 不携带带宽参数。

若过滤后没有任何可用节点，订阅 API 返回 422 和中文说明；前后台预览显示没有可用节点，用户侧禁用下载。关闭跳跃后恢复该协议原有的客户端格式支持。

## Xboard 导入

`scripts/import-xboard.ts` 接受上游真实导出的 Hy2 `port: "20000-21000"`，也接受单个 `port` 配合顶层 `ports`。前者转换为本地 `port: 20000` 与 `protocol_settings.hysteria2.ports: "20000-21000"`；已有 `server_port` 保持不变，缺省时使用所选单端口。导入 `protocol_settings.hop_interval` 为固定整数秒，缺省 30。

如果源同时提供范围 `port` 和 `ports`，两者规范化后必须一致，显式空 `ports` 也视为冲突。其它协议的动态端口、非法范围、无端口的非默认间隔、随机间隔字段或放在 `protocol_settings.ports` 的范围均不转换；即使 `--allow-unmapped` 也拒绝可能改变跳跃含义的已识别字段。转换完成后仍须确认公网转发与原监听端口一致。完整导入流程见 [迁移说明](migration.md)。

## 验证

`bun run test:hysteria2-hopping-contracts` 对照 45 组 TypeScript/WASM 输入，并检查格式过滤、IPv6 URI、端口与间隔输出及其它九种协议拒绝跳跃参数。`bun run test:hysteria2-hopping` 验证保存、用户组隔离、父子继承、监听端口分离、无可用节点报错、修改后 ETag 变化和关闭跳跃。`bun run test:import` 包含真实导出、显式范围、冲突与 17 组严格拒绝用例；`bun run test:clients` 添加原生端口跳跃配置解析 fixture。

共享 WASM 通过 Rust、45 组 TypeScript/WASM 输入、workerd/D1 及严格导入验证。官方 Sing-box 1.14.6 与 Mihomo 1.19.34 均通过原生配置检查。运行 `bun run test:loopback` 时，两种客户端各以 5 秒间隔连接临时 Hysteria2 服务。回环 UDP 转发器记录同一客户端至少使用两个不同端口，并通过 TCP 和 UDP 回显验证切换后的双向传输。公网端口映射与防火墙由节点部署设置。
