# 节点状态监控

管理后台「节点监控」和节点列表中的「监控」入口展示 V1/V2 已接收的心跳、资源状态与 V2 metrics / online 快照。页面可手动刷新，也可选择每 30 秒刷新；隐藏浏览器标签页暂停自动请求。当前展示最新快照，不记录或伪造历史趋势。

## 时间和有效状态

- 心跳：`node_status.last_seen_at`，由配置拉取、用户拉取或有效上报更新。启用节点最近 180 秒有心跳才标为在线；停用节点始终不计在线。
- 资源状态：`node_status.status_updated_at` 与有效资源状态一同写入。相同资源内容再次有效上报也更新采样时间，纯心跳不更新。缺少采样时间的快照标为「采样时间未知」，等待节点重新上报。
- 运行指标：使用 `node_status.metrics_updated_at`，与心跳、资源状态分别判断。过期或采样时间未知的快照仍可查看，但明确标注；异常或未来时间不会标为近期有效。
- 在线连接：使用完整节点快照的 `node_status.online_updated_at`；此时间与节点心跳都必须在最近 180 秒内，且不能在未来。纯心跳、资源或指标消息不会延长在线快照有效期。用户必须仍属于节点权限组，账户未封禁、套餐未过期且剩余流量为正；停用节点或不再符合条件的用户不返回在线记录。

资源图显示 CPU、内存、交换区和磁盘用量。运行指标包含 uptime、协程、节点活跃/累计连接、入出站字节速率、节点自报活跃/总用户、逐核心 CPU、1/5/15 分钟负载和内核运行状态。负载兼容数组 `[1m,5m,15m]` 或对象 `{load1,load5,load15}`；未提供的值显示缺失，不代填 0。资源总量为 0 时没有百分比；用量超过总量会提示异常。

## 管理 API

下列接口统一经过管理员会话认证，响应为 `{data:...}`。不接受节点 token 作为管理员凭据。

| GET 路径                                       | 参数                        | 响应                                                                       |
| ---------------------------------------------- | --------------------------- | -------------------------------------------------------------------------- |
| `/api/v2/admin/server/manage/telemetry/nodes`  | `page=1`、`search=节点名称` | `{items,page,has_more,server_time,freshness_seconds}`，每页 50             |
| `/api/v2/admin/server/manage/telemetry`        | `node_id`                   | `{node,status,metrics,connections,warnings,server_time,freshness_seconds}` |
| `/api/v2/admin/server/manage/telemetry/online` | `node_id`、`page=1`         | `{items,page,has_more,node_id,server_time,freshness_seconds}`，每页 50     |

分页接受 1–200，名称搜索不把 `%` / `_` 视为通配符。不存在节点返回 404，参数错误返回 422，未登录/普通用户分别返回 401/403。

`status` 和 `metrics` 均带 `state`（missing / unknown / fresh / stale / invalid）、`updated_at`、`expires_at` 和白名单 `data`。节点概要仅含编号、名称、协议、地址、启用状态、所属机器和心跳；不返回节点私钥、认证 token、用户 UUID 或订阅凭据。嵌套 `api` / `ws` 等任意指标内容可能携带敏感字符串，因此不在管理响应中原样输出。

`connections.users` 是查询时仍有效的账户数；`connections.connections` 是精确十进制字符串，避免多个安全整数相加后在 JavaScript 丢失精度。摘要最多统计 500 个账户，多于 500 时 `capped=true` 并显示 `+`，可继续分页查看。列表按用户编号升序，同一节点完整快照的各项 `seen_at` 相同，`expires_at` 为快照时间加 180 秒，页面在失效后要求刷新。列表只返回用户编号、邮箱、连接数和时间，不展示 IP、认证凭据或登录会话。

**连接数、IP 数与物理设备数是不同口径。** 本页不合计跨节点物理设备数量，也不改变节点端准入、设备限制或机器鉴权逻辑。

## 存储与验证

`node_status` 一次写入保存心跳、资源状态、运行指标及各自采样时间，并记录完整在线快照的时间。`node_online_connection` 以 `(node_id,user_id)` 复合主键保存连接数，使用 `STRICT, WITHOUT ROWID`；完整快照中不变的连接行不重复写入，连接变化时更新，离开时删除，显式空快照清空。省略 `online` 保留原快照及时间；重复报告不刷新任何时钟。在线 IP 的 `online_device` 及其 180 秒设备授权规则独立保留。不记录高频指标历史，也不额外写入 KV。

```sh
node tests/node-telemetry.mjs
node tests/node-telemetry.mjs --browser
```

测试读取统一构建的 Worker 和静态产物，使用隔离 D1/KV，禁止真实出站调用。覆盖管理员权限、凭据投影、心跳与采样时间隔离、同值/重复报告、空状态与无效上报、过期与权益过滤、分页、摘要上限、大整数、异常数据以及真实生产 CSP 下的移动页面。截图保存在 `build/node-telemetry-browser/`。
