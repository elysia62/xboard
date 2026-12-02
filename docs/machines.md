# 机器管理与节点绑定

实现参考固定上游 Xboard `d826a3b32f73bde24acce2a3ab033c6538ce121d` 的 `V2/Admin/Server/MachineController`、`V2/Server/MachineController`、`ServerV2` 和 `ServerService::getMachineNodes`。支持机器资源管理、节点绑定、HTTP 机器鉴权、负载采样；WebSocket 支持同一连接同步多个绑定节点，详见 [节点 WebSocket](node-websocket.md)。

## 管理 API 与页面

下列路径均在 `/api/v2/admin/server/machine` 下，必须使用管理员会话。前台用户不能访问。

| 方法 | 路径          | 请求及返回                                                                                                                                  |
| ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| GET  | `/fetch`      | `page` 默认每页 50；`all=1` 最多 2000。返回 `{data:[Machine...]}`，包含 `servers_count`、`load_status`、`last_seen_at`，不含任何 token/hash |
| POST | `/save`       | `{id?,name,notes?,is_active?}`。新建返回 `{data:{id,token,install_command}}`；更新返回 `{data:true}`，未传的 notes/is_active 保持原值       |
| POST | `/drop`       | `{id}`；解除节点绑定并删除机器及其负载历史，保留节点、独立凭据、流量与审计证据                                                              |
| POST | `/resetToken` | `{id}`；返回 `{data:{id,token,install_command}}`，旧机器 token 立即失效；`/rotateToken` 为别名                                              |
| GET  | `/nodes`      | `machine_id`；返回所有绑定节点，包括已停用节点；`/getNodes` 为别名                                                                          |
| GET  | `/history`    | `machine_id`、`range_hours=1..24`（默认 24）、`limit=10..1440`（默认 60）；范围内最近 N 条按时间升序返回；`/loadHistory` 为别名             |

管理列表请求 `GET /fetch?details=1`，返回 `data.items`、`total`、`page`、`per_page` 和全库 `summary`。每页默认 10 条，`page_size` 支持 1–500。可用 `search` 搜索名称、备注、数字编号或 `SID:编号`，重复传入 `status=online|offline|never|inactive` 和 `nodes=with_nodes|idle_nodes|high_load` 可多选。每组匹配任一选项，两组同时生效。

服务器启用且最近 5 分钟有心跳时计为在线。离线/失联统计包括已启用、心跳超时或从未上报的服务器。最近一次采样中 CPU 达到 85%、内存或磁盘达到 90% 即计为高负载。节点总数统计已绑定且未归档的独立节点。筛选和翻页时五项统计始终覆盖完整目录。

机器的 `name` 最长 255 字符，`notes` 最长 4000 字符。创建和轮换使用密码学随机 256 位 token，D1 仅存 SHA-256；没有 token 找回能力。与上游明文存储的区别：`getToken` / `installCommand` 返回 `409 machine_token_unrecoverable`，不会输出可重复读取的安装密钥。创建/轮换成功时返回一次性安装命令，使用上游 `cedar2025/xboard-node` 的 `install.sh`，包含当前访问域名、机器 ID 和新 token。审计仅保存动作、管理员编号和机器编号，不记录密钥或备注正文。

管理端 `/admin/machines` 提供创建、编辑、停用、轮换、删除确认、节点列表和负载历史。新建/轮换的密钥及可复制的安装命令只在当前弹窗出现一次，关闭后不会留在列表或浏览器持久存储。节点编辑页面可选择所属机器。`/server/manage/save` 中 `machine_id:null` 解除绑定，正整数绑定存在的机器；省略字段保留现有绑定。

## 节点 API 与身份边界

`POST /api/v2/server/machine/nodes` 接受 `{machine_id,token}`，响应与上游一致：

```json
{
  "nodes": [{ "id": 1, "type": "vless", "name": "线路 A" }],
  "base_config": { "push_interval": 60, "pull_interval": 60 }
}
```

仅列出当前机器绑定、enabled、未归档且没有父节点的独立节点。额外支持 GET，便于只读客户端接入；机器接口不接受 `node_id`。认证字段支持 JSON、query、Laravel 风格表单及 `Authorization: Bearer`。同一参数在多个位置不一致时拒绝。

机器模式请求 `/api/v2/server/{config,user,push,alive,alivelist,status,report}` 时增加 `machine_id`，并使用机器 token 和绑定节点的 `node_id`。`handshake` 在机器模式可以省略 `node_id`，返回启用的 WebSocket 地址；升级使用 machine_id 与机器 token。机器编号出现但为空、0、无效或机器 token 错误时拒绝，不会退回全局 token；嵌套机器编号也是无效参数。V1 UniProxy 不支持 machine_id，请使用 V2。

两种接入方式按上游并存：

- 显式提供 `machine_id`：只接受该机器的有效 token，机器启用且节点绑定正确、节点 enabled 才可访问；节点自有 token 和全局 `NODE_TOKEN` 均不能替代机器凭据。
- 省略 `machine_id`：继续原 server-token 行为。有独立 token 的节点只认独立 token，其余节点认全局 `NODE_TOKEN`。机器绑定和机器停用不撤销这条既有接入通道。

因此，机器停用或轮换只撤销机器凭据；要停止该机器上所有节点接入，应同时停用节点。换绑后旧机器立即无权读取或上报，新机器可访问；独立节点凭据保持原有作用域。删除机器会解除绑定，无法继续使用已删除的机器身份。

流量、在线与集中报告复用 V1/V2 的 `ingestNodeUpdate`。在同一 D1 batch 内重新检查机器启用状态、token hash 和节点归属，每条写入都带授权条件，轮换或换绑发生在报文处理前不会导致部分扣量。读取在返回前再次检查身份；已经完成最后一次授权检查的在途请求属于检查时有效请求。机器模式没有另建计费算法，也不增加新的去重作用域；`X-Report-Id` 的可选、冲突和重放语义见 [V2 节点对接](node-v2.md)。

## 心跳与负载

`POST /api/v2/server/machine/status`：

```json
{
  "machine_id": 1,
  "token": "替换为创建时返回的密钥",
  "cpu": 12.5,
  "mem": { "total": 8589934592, "used": 1073741824 },
  "swap": { "total": 0, "used": 0 },
  "disk": { "total": 107374182400, "used": 21474836480 },
  "net": { "in_speed": 1024.5, "out_speed": 2048 }
}
```

成功响应 `{data:true}`。CPU 为 0–100 的有限数，mem 必填且容量为非负安全整数；swap/disk 可省略，缺失字段补 0；网速为非负有限数，仅 in/out 均给出时保存 net。非法上报不写心跳或负载。机器状态独立于节点 `/status`。

读请求心跳最多每 60 秒更新一次。负载采用每分钟首个有效样本，同分钟后续合法报告返回成功但不重复写历史；`load_status.updated_at` 表示样本时间。历史按 `floor(timestamp/60)%1440` 覆盖槽位，最多 1440 行/机器，不依靠概率清理或无界 DELETE。查询永远过滤 24 小时以前的样本；停用机器的过期物理槽位最多仍有 1440 行，后续同槽采样覆盖，删除机器时全部清除。历史是分钟采样而非每个请求的原始遥测证据。

首次安装基线定义 `v2_server_machine` 与 `v2_server_machine_load_history`，`v2_server` 带有 nullable 外键 `machine_id` 及 `(machine_id,enabled,sort,id)` 索引。对应上游同名实体；时间统一 Unix 秒，token 改为哈希，历史使用固定槽主键限制增长。

## 本地验证

由主构建命令生成当前 Worker 后运行：

```sh
node tests/machines.mjs
node tests/machines.mjs --browser
node tests/node-v2.mjs
```

测试使用临时 D1、真实 workerd 和禁止出站的 provider；浏览器选项使用本机随机端口上的统一 Worker 及编译后的静态资源，覆盖创建、编辑、轮换、详情和删除。不会写开发者已有的 `.wrangler` 数据库，也不会安装节点或调用云端部署。
