# API 合同

成功响应通常为 `{data: ...}`，错误为 `{error:{code,message,request_id}}`，并携带对应 HTTP 状态与 X-Request-Id。写操作使用 POST JSON，完整请求最大 256 KiB。时间为 UTC Unix 秒，流量为字节。常规列表每页 50 条；用户管理列表支持每页 20、50、100 条，特殊目录和节点下发另有边界。

面板支持 HttpOnly Cookie 与 Bearer session。浏览器直接访问同一 Worker 的 `/api/*`，Cookie 写请求校验 Origin；管理路由要求管理员。订阅 token、面板 session、节点密钥和机器密钥彼此独立。

邀请、购买、订单、钱包、支付回调、佣金和退款路由均已移除，返回 404。配置不存在服务模式字段，不能通过改配置恢复这些功能。

## 身份与公共内容

以下路径相对 `/api/v1/passport`：

| 方法 | 路径             | 输入 / 行为                                               |
| ---- | ---------------- | --------------------------------------------------------- |
| POST | `/auth/register` | email、password；按实时注册与邮箱策略校验，注册不授予套餐 |
| POST | `/auth/login`    | email、password；签发 Cookie / Bearer session             |

首次管理员支持运行时 Secret 初始化，沿用 `/auth/login`；仅空管理员库创建一次，且不覆盖已有账户，见 [身份](identity.md)。

`GET /api/v1/guest/comm/config` 返回站点名、注册状态和邮箱后缀白名单。`GET /api/v1/guest/plan/fetch` 返回空数组。知识库公共接口见下文；访客没有订阅凭据或受限正文。

`GET /api/v1/client/subscribe?token=…&flag=shadowsocks` 提供 SIP008 JSON，也接受 `sip008` 别名；包含持久线路 UUID 与实时用户用量，完整字段和过滤语义见 [SIP008](sip008.md)。

## 用户接口

路径相对 `/api/v1/user`：

| 方法 | 路径                                                              | 行为                                                         |
| ---- | ----------------------------------------------------------------- | ------------------------------------------------------------ |
| GET  | `/info`、`/getSubscribe`                                          | 当前账户、已分配权益、订阅地址与用量                         |
| GET  | `/checkLogin`                                                     | 登录对象                                                     |
| GET  | `/plan/fetch?id?`                                                 | 仅本人当前套餐；id 指向其他套餐返回 404                      |
| GET  | `/subscribe/templates`                                            | 当前启用的 Clash/Sing-box 模板及全局版本，供浏览器 WASM 预览 |
| GET  | `/server/fetch`                                                   | 可访问节点的公共投影                                         |
| GET  | `/stat/getTrafficLog`                                             | 流量汇总                                                     |
| GET  | `/traffic/resetLogs`                                              | 本人的重置历史，不包含管理员备注                             |
| POST | `/gift-card/check`                                                | `{code}`；预览续费结果，不消耗次数                           |
| POST | `/gift-card/redeem`                                               | `{code,request_id,config_version}`；原子兑换                 |
| GET  | `/gift-card/history`、`/gift-card/detail?id=`、`/gift-card/types` | 本人兑换历史 / 详情、支持用途                                |
| POST | `/changePassword`                                                 | old_password、new_password；改密并撤销会话                   |
| POST | `/logout`                                                         | 撤销当前会话                                                 |
| POST | `/resetSecurity`                                                  | 轮换订阅 token 与代理 UUID，旧订阅立即失效                   |
| GET  | `/getActiveSession`                                               | 会话列表，current 标注当前登录                               |
| POST | `/removeActiveSession`                                            | 撤销本账户的指定会话                                         |
| GET  | `/notice/fetch?current=1`                                         | 发布的公告，每页 5 条，响应含 total                          |

套餐额度和期限只由管理员或续费兑换更新。有效用户续费保持个人限额与重置日历；过期续费从当前时间开始并清零用量。预览与保存发生权益版本冲突时返回 409，客户端重新预览；网络重试复用原 request_id。

## 知识库

用户和 guest 前缀提供：

| GET 路径                                | 行为                                                                               |
| --------------------------------------- | ---------------------------------------------------------------------------------- |
| `/knowledge/languages`                  | 已发布文章语言列表                                                                 |
| `/knowledge/getCategory?language=zh-CN` | 指定语言分类                                                                       |
| `/knowledge/fetch`                      | 按分类返回已发布文章，支持 language、category 和 keyword，空目录返回 []            |
| `/knowledge/fetch?id=123`               | 已发布文章，包含 id、category、title、body 和 updated_at，未发布或不存在时返回 404 |

内容包含 content/body 别名。语言使用规范 BCP 47 标签。先删除不可访问的 `<!--access start-->...<!--access end-->`，再匹配正文和替换 `{{siteName}}`、`{{subscribeUrl}}`、`{{urlEncodeSubscribeUrl}}`、`{{safeBase64SubscribeUrl}}`。订阅凭据仅为有效用户展开；响应 private/no-store。单语言分类目录最多 2000 条，超出须按语言或分类缩小范围；未经授权的搜索与上限错误都不依据隐藏正文。所有读者统一在内容权限处理后使用 Unicode 小写转换进行不区分大小写的字面搜索；目录上限在搜索前检查。

## 管理接口

固定前缀 `/api/v2/admin`：

| 方法     | 路径                                                       | 行为                                                              |
| -------- | ---------------------------------------------------------- | ----------------------------------------------------------------- |
| GET      | `/stat/overview`、`/stat/traffic`                          | 用户 / 有效服务 / 节点 / 在线 / 续费 / 流量统计                   |
| GET      | `/user/fetch`、`/user/detail?id=`                          | 用户目录返回 items/total/page/per_page，详情返回权益；不返回凭据  |
| POST     | `/user/generate`、`/user/dumpCSV`                          | 创建单个或批量用户，导出用户 CSV                                  |
| POST     | `/user/update`                                             | `{id,banned}`，带版本的邮箱与备注编辑，或完整权益变更（下述合同） |
| GET      | `/user/subscriptionUrl?id=`                                | 按当前订阅路径取一个用户的链接，响应禁止缓存                      |
| GET      | `/stat/getStatUser?user_id=&page=&page_size=`              | 对应用户的分页流量记录及总数                                      |
| GET      | `/user/serviceHistory?id=`                                 | 不可变权益前后快照与审计                                          |
| POST     | `/user/resetTraffic`                                       | `{id,request_id,reason}`；人工重置                                |
| GET      | `/user/resetLogs?id=`                                      | 包含管理员原因的重置历史                                          |
| GET/POST | `/plan/fetch`、`/plan/save`                                | 权益模板；无价格 / 销售字段                                       |
| GET/POST | `/server/group/fetch`、`/server/group/save`                | 权限组                                                            |
| GET/POST | `/server/manage/getNodes`、`/server/manage/save`           | 节点及完整协议参数                                                |
| POST     | `/server/manage/generateKey`、`/server/manage/rotateToken` | 生成协议密钥 / 轮换节点鉴权 token                                 |
| GET/POST | `/config/fetch`、`/config/save`                            | 站点、注册域名及重置策略                                          |
| GET/POST | `/notice/fetch`、`/notice/save`                            | 公告分页、创建与带 revision 的编辑                                |
| GET      | `/audit/fetch`                                             | 操作审计分页                                                      |
| GET      | `/system/status`                                           | 三项任务状态、运行历史、积压                                      |
| POST     | `/system/jobs/run`                                         | job 仅 traffic_reset / cleanup                                    |

权限组管理页请求 `GET /api/v2/admin/server/group/fetch?details=1`，返回 `{items,total,page,per_page}`。可按组名 `search`、排序字段 `sort`（`id`、`name`、`users_count`、`server_count`）、方向 `direction`、页码 `page` 和每页行数 `page_size`（1–500）查询，默认按 ID 降序取 10 行。用户数统计该组未归档的成员，节点数统计该组未归档的节点和线路别名，均包含停用记录。节点与套餐选择器仍可使用 `?all=1` 获取精简列表。权限组改名同时提交 `id`、新 `name` 和打开表单时的 `previous_name`。原名已变或记录已删除返回 409。组名长度为 2–50，仅支持英文字母、数字、U+4E00–U+9FA5 范围内的汉字、下划线及连字符。

完整权益变更为 `{id,config_version,request_id,note,plan_id,group_id,transfer_enable,expired_at,speed_limit,device_limit,reset_traffic_method,reset_usage}`。request_id 为 UUID；更新冲突为 409。撤销必须 plan_id/group_id=null，额度 / 限额为 0、expired_at=0、策略 never、reset_usage=true。具体语义见 [权益管理](user-service.md)。

套餐保存支持 name、content、group_id、transfer_enable、speed_limit、device_limit、reset_traffic_method、renew、capacity_limit、sort，更新带 id。capacity_limit=null 不限，0 不再新增有效权益。用户目录搜索为 search。

续费码管理提供 `/gift-card/generate-codes`、`codes`、`batches`、`toggle-code`、`disable-batch`、`usages`，完整参数见 [优惠码](managed-service.md)。机器管理路径和 token 合同见 [机器管理](machines.md)。

知识库管理提供 GET `/knowledge/fetch?page=&language=&category=`、`detail?id=`、`getCategory?language=`；POST `/knowledge/save` 为 `{id?,revision?,title,category,content,language,show,sort}`。新建 language 默认 zh-CN；更新必须带当前 revision。显隐 `/knowledge/show` 为 `{id,revision,show}`，删除 `/knowledge/drop` 为 `{id,revision}`。成功返回新版本；并发过期请求为 409，失败不写成功审计。文章编号不因删除而复用，旧编辑窗口的保存、显隐或删除不能命中新建文章。

管理端节点监控提供 GET `/server/manage/telemetry/nodes?page=&search=`、`/server/manage/telemetry?node_id=`、`/server/manage/telemetry/online?node_id=&page=`，区分心跳、状态、度量的时间与过期状态；不返回节点凭据或原始 IP，详见 [节点监控](node-telemetry.md)。

系统设置的 GET/POST `/subscribe/template/editor` 按六个客户端读取原文、校验并自动保存。提交需带当前 `id`、`revision`，首次保存两项均为 null。模板管理还提供 GET `/subscribe/template/fetch?id?` 和 POST `/subscribe/template/save`、`validate`、`activate`、`drop`。同格式只启用一个模板，更新/切换/删除必须带 revision，缓存键包含模板全局版本。完整 JSON 合同见 [订阅模板](subscription-templates.md)。

公告与知识库后台列表按标题搜索，返回 `data.items` 和 `data.total`。两者均接受 `page` 和 `page_size`，公告默认每页 50 条，知识库默认每页 10 条。列表只读取摘要，编辑时按 ID 获取正文。两者的 `GET /sort` 和 `POST /sort` 分别读取和保存排序。

公告现已支持 `/notice/show`（显式 show）、`/notice/drop` 和 `/notice/sort`，编辑/显隐/删除需当前 revision，排序提交 ids 及对应 revisions。保存可配置 HTTPS 图片 `img_url`、标签 `tags` 和弹窗 `popup`，用户 `/notice/fetch?popup=1` 读取已发布的弹窗公告。删除保留历史 ID，失败不会写成功审计；详见 [公告管理](notices.md)。

## 订阅与节点

`GET /api/v1/client/subscribe?token=...&flag=clash|sing-box|surge|quantumult%20x|v2ray|loon|stash|surfboard|shadowrocket|shadowsocks`；过滤参数、URI 形式及协议能力见 [兼容性](compatibility.md)。每次响应先检查 D1 权益再使用 KV。ETag 的 304 也不能绕过封禁、额度或凭据轮换。

V1 为 `/api/v1/server/UniProxy`；V2 为 `/api/v2/server`。支持 config/user/alivelist、push/alive/status，V2 另有握手、机器发现和 report 合并上报。server-token 或 machine-token 权限始终在 D1 校验。完整正文最多 256 KiB，单次流量最多 500 用户，稳定 X-Report-Id 可安全重试。详细合同见 [节点 V2](node-v2.md)，不要把路径相近视为任意节点程序完全兼容。

系统设置自动保存修改的字段。`/config/save` 接受非空的部分更新。白名单开关和域名列表须一起提交。`show_info_to_server_enable` 和 `show_protocol_to_server_enable` 分别控制订阅信息行与协议名前缀，默认关闭。

管理 `/config/fetch`、`/config/save` 支持 `server_push_interval`（30–120）和 `server_pull_interval`（30–3600）整数秒，默认均为 120，保存时可省略并保留旧值。V1/V2、机器与 WebSocket 的 `base_config` 按当前设置下发，旧 ETag 随修改失效；边界与延迟见 [节点同步间隔](node-intervals.md)。

## 新增运营与客户端接口

节点路由、父子线路、时段倍率、批量编辑、复制和保留历史的归档接口见 [节点运营](node-operations.md)。用户批量创建/封禁、订阅重置、归档、CSV 导出、日期流量排名与管理员重置用户密码见 [用户运营](user-operations.md)。批量运营、权益修改及订阅重置使用版本校验与请求编号保护并发和重试；密码重置同事务更新密码、撤销会话并写入审计。

`GET /server/manage/getNodes` 另返回节点原始累计 `u`、`d`、`traffic_revision` 和 `traffic_reset_at`。`POST /server/manage/resetTraffic` 接收 `{id,revision,traffic_revision,request_id}`，`batchResetTraffic` 接收 `{nodes:[{id,revision,traffic_revision}],request_id}`，最多 100 个物理节点。重置只改变节点累计，不改变用户额度、日统计或配置版本；去重重试不会清除后续新流量。

节点保存和列表支持 `transfer_enable`，单位为原始流量字节，范围为 `0..9007199254740991`。`0` 或保存时显式 `null` 表示不限，编辑时省略保留当前值。线路别名继承父节点配额和计数；达到上限后从用户节点列表与订阅中排除，提高上限或重置后恢复。跨越配额边界会更新订阅缓存版本，但不会主动断开节点既有连接。详见 [节点总流量配额](node-operations.md#节点总流量配额)。

`GET /api/v2/server/ws` 提供经过节点或机器鉴权的 WebSocket 升级，消息与授权复核规则见 [WebSocket](node-websocket.md)。`/api/v1/server/ShadowsocksTidalab` 和 `/api/v1/server/TrojanTidalab` 提供基础旧节点适配。

管理员 `GET /api/v2/admin/app/fetch`、`POST /api/v2/admin/app/save` 管理客户端名称、描述、HTTPS 链接及平台版本；保存携带当前 revision，过期返回 409。客户端 `GET /api/v2/client/app/getConfig`、`getVersion` 需要有效订阅 token，完整合同与新增格式见 [客户端兼容](client-operations.md)。

## 不实现的接口

工单、附件及可编辑邮件模板路由已移除；已认证调用 `/ticket/*`、管理端 `/mail/template/*` 和用户 `/getStat` 返回 404。通知偏好、自动邮件提醒和管理员群发路由同样已移除，后台统计与自有客户端配置不声明这些功能。所有 API 请求体上限统一为 256 KiB。首次安装不创建相关业务表，见 [功能范围](retired-support.md)。

### ECH 与 VLESS 配置

管理员 `POST /api/v2/admin/server/manage/generateKey` 接受 `{kind:"ech",public_name}` 或 `{kind:"vless",appearance?,rtt?,ticket_seconds?,key_count?,key_types?}`。ECH 返回 `{key,config}`。VLESS 返回 `{encryption,decryption}`，默认生成一对密钥，使用 native、0rtt 和 600 秒票据。`key_count` 接受 1–8 的整数，用于生成全 X25519 链。也可使用 `key_types` 按顺序提供 1–8 个 `x25519` 或 `mlkem768`。两个字段互斥。结果保存在草稿，提交节点后生效。`generateEchKey` 也接受 `{public_name}`。保存时校验密钥配对并规范化 ECH 配置。节点 V1/V2 使用 `tls_settings.ech.key` 和 `decryption` 下发服务端私钥，订阅和用户节点投影仅含公开配置。[高级 TLS 与加密](advanced-tls.md)

VLESS XHTTP 的高级参数为 `protocol_settings.transport.extra`，使用受校验的 Xray camelCase 字段；节点 V1/V2 对应 `networkSettings.extra`。默认空对象，旧记录无需迁移；非 XHTTP 不允许非空 extra。下载连接的 endpoint/TLS 必须显式填写，禁止递归和私钥字段。保存仍执行 revision/CAS、父子传播与订阅缓存更新；完整字段、范围与客户端过滤见 [XHTTP 高级配置](xhttp-advanced.md)。

用户的 Telegram 绑定引导由 `GET /api/v1/user/comm/config` 与 `GET /api/v1/user/telegram/getBotInfo` 提供。管理员保存机器人与讨论组配置后，在「系统设置 → Telegram设置」注册 Webhook。命令、回调地址、鉴权和响应字段见 [Telegram 配置](telegram.md)。
