# 节点 WebSocket

`GET/POST /api/v2/server/handshake` 返回 `websocket.enabled=true` 与同一 Worker 的 `ws_url`，地址为 `/api/v2/server/ws`。连接使用 `node_id + token` 或 `machine_id + token`；支持 Authorization Bearer，查询和头部凭据同时存在时必须相同。只有独立节点能建立连接，线路别名通过父节点服务。浏览器 Origin 请求被拒绝。

连接成功依次发送 `auth.success`、`sync.config`、`sync.users`、`sync.devices`。机器连接中的节点事件在 `data.node_id` 标明归属，节点集合变化使用 `sync.nodes`。配置和用户组装复用 HTTP 接口，路由、倍率和权益计算没有另一套实现。`base_config` 使用当前 [节点同步间隔](node-intervals.md)，但 WebSocket 自身的 25 秒心跳比较周期保持独立。

| 客户端事件        | 行为                                                             |
| ----------------- | ---------------------------------------------------------------- |
| `pong`            | 校验当前凭据、绑定和启用状态，再同步变化的配置、用户及设备       |
| `request.sync`    | 主动拉取变化的快照                                               |
| `request.devices` | 返回该节点当前授权用户的跨节点在线 IP 集合                       |
| `report.devices`  | 当前节点完整在线 IP 快照，空对象清空；可用 `data.devices` 包装   |
| `node.status`     | 提交 CPU / 内存等状态，或已有 V2 白名单指标                      |
| `report.traffic`  | 提交 `data.traffic`，必须带持久 `report_id`，成功回 `report.ack` |

流量 `report_id` 与 HTTP 的 `X-Report-Id` 共用事务去重；重连重试使用原编号。每条消息重新检查 D1 权限，轮换 token、停用节点或解除机器绑定会阻断下一条消息。封禁、撤销、续费、额度耗尽等变化在后续同步反映。在线 IP 是会话指标，不是物理设备数；节点仍负责执行限速和设备准入。

本实现保持一个 Worker，使用标准 `WebSocketPair`，没有另建 Worker 或 Durable Object。每 25 秒发送 `ping`，75 秒未收到 `pong` 关闭。同步由入站心跳触发并比较快照摘要；这是最多约一个心跳周期的同步，不承诺上游 Redis 广播式即时推送。跨连接共享状态来自 D1。同一轮多节点同步仅查询一次全局间隔设置，下一轮重新读取，不跨消息缓存配置或授权；设备和流量消息不会为机器发现额外读取间隔设置。运行时重启或部署可断开连接，客户端应重连并接收完整快照。参考 [Cloudflare WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/)。

边界：每条 JSON 文本最多 256 KiB；单连接最多 32 个独立节点；单节点最多 5000 个授权用户、10000 条设备记录；单个出站快照最多 2 MiB。每分钟最多 120 条消息、最多 8 条排队任务；同步限额超出会关闭并要求拆分或使用 HTTP。128 个连接上限仅限制单 isolate 内存，不是全局容量保证。周期性 D1 查询和快照编码需要实际云端 CPU 与数据库压测。

`tests/node-websocket.mjs` 使用真实 workerd WebSocket，验证升级鉴权、首次同步、流量去重、设备快照、封禁同步、token 撤销及机器解绑。尚未将特定 Xboard-Node 发行版本接入公网，不能据此声称所有节点客户端免修改兼容。
