# 短订阅地址

用户「我的订阅」现在使用 `https://面板域名/s/{token}`。格式、线路与协议筛选仍通过查询参数传递，例如 `/s/{token}?flag=stash&filter=日本&types=trojan`。不指定格式时使用原有 User-Agent 识别。知识库中的 `subscribeUrl`、`urlEncodeSubscribeUrl`、`safeBase64SubscribeUrl` 同步生成短地址；浏览器预览仍调用共享 WASM。

短路径直接调用与 `/api/v1/client/subscribe?token=…` 相同的处理函数，不做 HTTP 重定向或内部网络请求，不创建短链表、不缩短或另外生成令牌。两种入口共用节点和模板版本缓存、ETag、订阅用量响应头、SIP008 实时用量、权限与客户端能力过滤。命中缓存或返回 304 前仍查询当前用户权益；封禁、到期、流量耗尽及重置凭据即时生效。重置后旧短地址和旧 API 地址一起失效。

## 配置前缀

默认 `SUBSCRIBE_PATH` 为 `s`。改成 `feed` 时，同时修改：

1. `apps/api/wrangler.jsonc` 的 `vars.SUBSCRIBE_PATH` 为 `feed`。
2. 该文件和根 `wrangler.jsonc` 的 `assets.run_worker_first` 均改为 `["/api", "/api/*", "/admin", "/feed", "/feed/*"]`。
3. 执行完整构建及 `bun run preflight --artifacts`，再按既有流程发布。

前缀是单个 1–32 字符的路径段，小写字母开头，后续只允许小写字母、数字、下划线和连字符，不带 `/`。API、后台、静态资源和已有用户页面路径保留，不能用作前缀。未设置变量时使用 `s`，空字符串报错。前缀与两份静态路由配置不一致时，构建和部署预检失败；避免静态同名文件绕过订阅处理。改变前缀后用户需要重新获取订阅地址，不保留旧前缀别名。此设置属于部署配置，不在管理端动态切换。

## 请求边界

- 短路径只从路径读取令牌；若同时传 `token` 查询参数，返回 422，包含相同值、空值和重复值的情况。
- 有效令牌为现有的 32–64 位十六进制字符串。编码后的令牌、编码分隔符及无效或撤销令牌返回 403；Cookie/Bearer 会话不能替代它。
- 前缀根路径、空令牌和额外路径段返回 JSON 404，不进入前端页面。GET/HEAD 可用；其他方法返回 405，OPTIONS 由现有 CORS 处理。
- 正常订阅与 304 使用 `private, no-store`，错误使用 `no-store`，并保持 `no-referrer`。错误正文和应用错误日志不输出令牌或原始 URL。
- 无可用线路、无兼容协议或模板分组无法展开时，沿用 422，不生成纯直连配置。现有长 API 地址仍可作为 API 入口使用。

上游 [routes/web.php](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/routes/web.php) 同样将配置前缀和路径令牌交给订阅处理。本项目用部署变量配置前缀，明确拒绝路径/查询双令牌；不复刻上游所有 URL 设置或主题接口。

## 验证

`node tests/short-subscriptions.mjs` 对默认和自定义前缀分别验证：短/长输出及响应头一致、格式别名和 UA、筛选、HEAD/304、CORS、令牌隔离与轮换、即时撤权、四种启用模板、SIP008 实时用量、知识库 URL、前端导航与静态资源分离。`--browser` 追加移动端展示、筛选、WASM 预览和重置流程，已纳入 CI。

发布工具测试验证前缀格式、保留路径及静态路由一致性；真实 Wrangler 运行套件还包含静态文件与短订阅路径重名的情况。当前环境禁止监听本地端口，业务回归使用真实编译 Worker/WASM 加 Node SQLite/Map/静态文件适配器执行；这不等于 workerd/D1/KV、浏览器或云端运行验收。
