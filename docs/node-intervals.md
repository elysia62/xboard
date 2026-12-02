# 节点同步间隔

管理端「系统设置 → 节点配置」可以配置上报和拉取间隔。配置名沿用固定 Xboard 参考版本的 `server_push_interval` / `server_pull_interval`。默认间隔均为 120 秒。原版 Xboard 参考版本默认均为 60 秒，此处按当前部署要求调整。

| 管理配置               |   默认 | 可保存范围      | 节点 `base_config` 字段 |
| ---------------------- | -----: | --------------- | ----------------------- |
| `server_push_interval` | 120 秒 | 整数 30–120 秒  | `push_interval`         |
| `server_pull_interval` | 120 秒 | 整数 30–3600 秒 | `pull_interval`         |

配置通过管理员 `GET /api/v2/admin/config/fetch` 读取、`POST /api/v2/admin/config/save` 保存。界面在输入停顿后逐项保存，字符串、小数和越界值返回 422。普通用户不能读写管理配置。

V1 UniProxy / V2 的 config、机器 nodes 和 WebSocket `sync.config` 共用这些设置。修改后旧配置 ETag 失效，下一次拉取返回新间隔；不批量改写每个节点，也不轮换用户或节点凭据。节点程序需要实际遵循下发参数；面板无法强制远端计时器刷新，重启或再次拉取的行为需按所用发行版验收。

`push_interval=120` 可以减少周期报告次数，但用量和在线状态更新会更晚。当前设备及连接快照有效期为 180 秒，因此有意不接受上游任意数值或 300 秒推送。丢包、重试和延迟仍可能导致在线快照过期。`pull_interval` 越大，节点看到封禁、续费、额度耗尽等变化越慢，常规部署建议 60–120 秒；3600 是输入上限，不是推荐值。

WebSocket 的 ping / 变化比较仍由约 25 秒心跳驱动。当前 Xboard-Node 还默认每 10 秒发送 node.status，由节点 `ws.status_interval` 控制。这两种频率都不受面板 push/pull 字段控制。HTTP 配置拉取读取 D1 的 settings revision，并访问对应 KV 缓存；默认 120 秒约产生 720 次 KV 读取/节点/天。一次 WebSocket 同步为该连接所有节点共用一份设置快照，下一轮重新读取；每 25 秒同步约 3456 次/连接/天。普通设备/流量消息和空机器无需读取这些设置，但始终重新鉴权。KV 的 24 小时 TTL 减少写入，不会豁免读取费用。

导入 JSON 可提供两个同名顶层整数；省略时导入 120 秒。越界会写入报告并阻止 SQL 生成，即使启用 `--allow-unmapped`。详见 [旧库导入](migration.md)。

当前 Xboard-Node `0a29338e` 的 alive IP 集合只在 hash 变化时重报，与本项目 180 秒快照过期存在验收边界。稳定 IP 在持续连接期间也需要节点端周期刷新，否则会从跨节点设备列表过期。online 连接数不包含 IP，不能用它给全部旧 IP 续期。

费用估算需结合实际报告的流量行、在线 IP 和连接记录，不能把注册人数直接当成在线人数；参见 [免费额度与容量](free-tier-capacity.md)。提高间隔不解决免费 Worker 单次 10ms CPU 对密码哈希的限制。

验证：`bun run test:node-intervals`、`bun run test:node-intervals-browser`。测试涵盖默认值、范围、权限、旧编辑器、ETag、V1/V2/机器/WebSocket 和实际单 Worker 的移动端保存/刷新。
