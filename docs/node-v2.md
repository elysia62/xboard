# V2 节点 HTTP 对接

参考固定上游 Xboard `d826a3b32f73bde24acce2a3ab033c6538ce121d` 的 `V2/ServerRoute`、`ServerV2`、`ServerController` 与 `ServerService`。实现 server-token 与 machine-token HTTP 模式，并保留原有独立节点 token 约束；不声明所有 Xboard-Node 版本或 WebSocket 管理可直接替换。

## 路径与认证

| 方法       | 路径                       | 成功响应                                                                    |
| ---------- | -------------------------- | --------------------------------------------------------------------------- |
| GET / POST | `/api/v2/server/handshake` | `{"websocket":{"enabled":true,"ws_url":"wss://面板域名/api/v2/server/ws"}}` |
| GET        | `/api/v2/server/config`    | 与 V1 UniProxy 相同的配置对象及 ETag                                        |
| GET        | `/api/v2/server/user`      | `{"users":[...]}` 及 ETag                                                   |
| POST       | `/api/v2/server/push`      | `{"data":true}`                                                             |
| POST       | `/api/v2/server/alive`     | `{"data":true}`                                                             |
| GET        | `/api/v2/server/alivelist` | `{"alive":{"用户ID":设备IP数}}`                                             |
| POST       | `/api/v2/server/status`    | `{"data":true,"code":0,"message":"success"}`                                |
| POST       | `/api/v2/server/report`    | `{"data":true}`                                                             |

认证接受 query、JSON 正文或 `application/x-www-form-urlencoded` 的 `node_id`、`token`，也支持 `Authorization: Bearer ...`。同一凭据出现在不同位置且不一致时拒绝，不能靠参数覆盖切换节点身份。V2 不需要 `node_type`；配置与下发使用库中节点的实际协议。

省略 `machine_id`、指定 `node_id` 后，必须是 enabled 节点，且 token 与该节点匹配。设置了独立 token 的节点仅接受独立 token，不能退回全局 `NODE_TOKEN`。未设独立 token 的节点接受全局 `NODE_TOKEN`。不存在、禁用或错误 token 均返回 `403`。

省略 `machine_id` 的握手可以不带 `node_id`，此时仅接受全局 token，响应声明 WebSocket 地址，不返回任何节点列表或独立节点信息；实际升级必须明确提供 node_id 或 machine_id。提供 `machine_id` 则必须使用有效机器 token，节点必须属于该机器且启用；空值、0、错误 token 或嵌套机器编号被拒绝，不能退回 server-token。机器模式握手同样允许省略节点编号。`/server/machine/nodes`、`/server/machine/status` 和管理后台已实现，完整契约及两种认证并存规则见 [机器管理](machines.md)。

## 集中上报

报文形状来自上游 `ServerController::report`，各段可省略或为 null；整个 HTTP 请求上限 256 KiB。

```json
{
  "traffic": { "123": [1024, 2048] },
  "alive": { "123": ["192.0.2.10", "2001:db8::10"] },
  "online": { "123": 2 },
  "status": {
    "cpu": 12.5,
    "mem": { "total": 8589934592, "used": 1073741824 },
    "swap": { "total": 0, "used": 0 },
    "disk": { "total": 107374182400, "used": 21474836480 },
    "kernel_status": true
  },
  "metrics": {
    "uptime": 3600,
    "goroutines": 64,
    "active_connections": 2,
    "total_connections": 50,
    "total_users": 20,
    "active_users": 1,
    "inbound_speed": 1024,
    "outbound_speed": 2048,
    "cpu_per_core": [10, 15],
    "load": [0.1, 0.2, 0.3],
    "speed_limiter": {},
    "gc": {},
    "api": {},
    "ws": {},
    "limits": {},
    "kernel_status": true
  }
}
```

`traffic` 是增量字节，最多 500 个用户，必须为非负安全整数；按节点倍率通过同一 Rust WASM 核心计算。`alive` 每用户最多 100 个 IP，总计最多 1000 个，IPv6 规范化后与 V1 共用去重及权益过滤。`online` 是连接数映射，最多 500 个用户，独立于设备 IP 数，不用于设备授权。

`status` 中 CPU 为 0–100，内存、交换区与磁盘为非负安全整数。集中上报允许缺失字段并按上游行为补 0；独立 `/status` 保留原 UniProxy 要求完整 CPU/mem/swap/disk 的契约。`metrics` 支持示例中的上游字段，整体最多 32 KiB，嵌套深度和集合大小受限，计数必须是安全非负整数。未知顶层报告或指标字段拒绝，防止静默接收无法处理的业务。

表单支持 Laravel 风格，例如 `traffic[123][0]=1024&traffic[123][1]=2048`、`alive[123][]=192.0.2.10`、`status[mem][used]=1024`；也可将 `traffic` / `alive` / `status` / `metrics` 整段编码为 JSON 字符串。禁止重复同名字段、原型字段与结构冲突。

## 幂等与事务边界

V1 与 V2 共用 `ingestNodeUpdate`，不维护两份计费逻辑。所有段先解析、验证并完成倍率计算，再在同一个 D1 batch 中写入流量、在线设备、连接数、metrics 和心跳。任一段无效或数据库写入失败，整个报告回滚；无效报告也不会刷新心跳。

节点可提供 `X-Report-Id`，长度 1–100，字符范围 `[A-Za-z0-9_.:-]`。成功时响应同名 header。建议在节点持久化每批 ID，重试时保持 ID 与完整报文不变：

- 同节点、同 ID、相同完整报文只首次执行，之后返回成功而不重复写状态。
- 同 ID 改变 traffic、alive、online、status 或 metrics 任意内容，返回 `409 / report_id_conflict`，整批不写入。
- 旧报告重试不会用旧 alive/status 覆盖更新的快照，也不会刷新其时间戳。
- ID 以节点为作用域，不同节点可用相同字符串。V1 `/push` 与 V2 `/push`、`/report` 共用流量批次 ID，同一个 ID 的增量不会跨版本重复收费；不同增量返回冲突。
- 用户流量重置、权限组改变不会清除已处理批次的去重身份。

为兼容已有节点，`X-Report-Id` 可省略。此时每次生成新 ID，并按独立增量处理：相同报文再次发送会再次入账。没有持久批次编号的原协议无法判断“网络重试”还是“新批次恰好相同”；仅接收成功响应中的 ID 也不能覆盖响应丢失的场景。不要声称无 ID 节点具备 exactly-once 保证。

集中 `alive` / `online` 使用完整快照语义，显式空对象清空该节点对应记录，省略该字段则保持原快照。上游逐用户写缓存、空数组不处理，故此处有明确差异；节点应每次提供该段的完整当前快照。旧报告的身份包含原始字段内容，调整数组顺序等内容后重试应使用新批次 ID。

## 数据与限制

首次安装基线包含：

- `node_report_batch`：完整报文哈希和写入归属，不存原始报文或认证 token。与 `traffic_batch` 一样保留重放证据，不能在没有明确最大重试期限时自动删除。
- `node_online_connection`：每节点/用户保存连接数，完整快照中不变的行不重复写入；连接变化时更新、离开时删除，显式空快照清空。
- `node_status`：每节点一行合并心跳、最新资源与运行指标，分别保留采样时间；`online_updated_at` 记录完整连接数快照的时间。资源、指标与纯心跳不会延长连接数快照的有效期。

在线授权仍以 `online_device` 最近 180 秒和当前用户/节点权限为准。连接数、资源和 metrics 可在管理后台「节点监控」查询，分别显示采样时间与过期状态；见 [节点状态监控](node-telemetry.md)。IP 数不等于物理设备数，严格跨节点连接准入仍由节点端或额外协调机制实现。

握手返回 WebSocket 地址，节点可以使用 [WebSocket 同步](node-websocket.md) 或继续 HTTP 拉取与上报。WebSocket 使用入站心跳驱动配置、用户和设备快照同步，具体消息格式及重连约束见专页。节点系统状态可以含上游 `kernel_status`，但面板不会远程启动、停止或安装节点进程。实际代理数据通路与每个节点版本的行为仍需专门验收。

## 验证

```sh
node tests/machines.mjs
node tests/node-v2.mjs
node tests/node-telemetry.mjs
node tests/worker.mjs
node tests/protocols.mjs
node tests/workflows.mjs
```

V2 测试使用临时 D1 和真实 workerd，禁止外部请求，覆盖全部认证位置、独立 token、禁用节点、ETag 心跳、12 个并发重试、完整报文冲突、旧快照回放、无 ID 增量模式、跨 V1/V2 去重、无效段零写入、注入数据库失败后整批回滚、权限组变化和流量重置后重放。
