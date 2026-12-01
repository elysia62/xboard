# 本地开发与 Cloudflare 部署

## 工具链与干净检出

Bun 用于依赖管理、构建和开发脚本；API 实际运行在 Cloudflare 的 workerd。Rust 使用 stable、edition 2024。准备 Node `26.13.1` 和 Bun `1.4.5` 后，本地与 Cloudflare 都使用 `bun run build`：该入口调用 `scripts/build-ci.sh`，准备 Rust stable、WASM target、Clippy 和 wasm-pack，按锁文件安装依赖，再调用内部 TypeScript 构建脚本。无需另填 Shell 构建命令。仓库锁定 Bun / Wrangler / Vite 等依赖，不要以全局 Wrangler 覆盖仓库依赖。首次安装 Rust 或 wasm-pack 需要下载；首次 WASM 构建还可能下载 wasm-bindgen CLI，下载受限时会回退到 Cargo 编译，耗时明显长于后续构建。

```sh
bun run build
bun run setup:local
```

`preflight` 默认离线检查本地配置，允许仓库中的示例域名及尚未配置的云资源 ID。`setup:local` 先校验 SQL 快照与全部迁移一致，再创建权限 `0600` 的 `.dev.vars`，生成随机节点 token，应用本地迁移。已存在的 `.dev.vars` 会保留。迁移数量由脚本读取目录统计，当前仅包含 0001_schema.sql 和 0002_invariants.sql 两份首次安装基线。不要提交本地数据库、`.dev.vars`、节点或邮件密钥。

Wrangler 默认将本地 D1 保存在项目状态目录。需要独立数据库时，以下两个命令使用同一绝对路径；这不会切换默认 `bun run dev` 的数据库：

```sh
bun run setup:local --persist-to /tmp/xboard-sandbox
bun run admin:create --local --persist-to /tmp/xboard-sandbox
```

设置 `XBOARD_ADMIN_EMAIL` 和 `XBOARD_ADMIN_PASSWORD` 后执行 `bun run admin:create --local`。脚本在本机 WASM 中生成 Argon2id 哈希，通过 `0600` 临时 SQL 文件插入管理员，并在结束时删除文件；不会将已有用户静默提升为管理员。原始密码不会出现在 SQL 或命令参数，也不会传给 Wrangler 子进程。真实密码应通过受控环境注入，避免写入公开 shell 历史或 CI 日志。

```sh
bun run dev
```

开发服务绑定 `127.0.0.1`：对外入口为 `http://127.0.0.1:5173/`（用户）和 `http://127.0.0.1:5173/admin/`（管理）。用户 Vite 将 `/admin` 转发到内部管理 Vite `5174`，`/api` 转发到 Worker `8787`，浏览器使用同一个站点。启动前检查端口占用；启动时按 Rust 源码与产物摘要检查 WASM，过期时重建。运行期间修改 Rust 后执行 `bun run build:wasm`，Wrangler 会监听生成模块。任一服务退出或收到退出信号，脚本会停止整组进程，包括 Vite/workerd 后代。开发工具不自动访问远端 D1。

需要按生产拓扑检查时执行 `bun run dev:worker`：先完整构建、应用本地迁移，再启动一个带 Static Assets 的 Worker。统一入口为 `http://127.0.0.1:8787/`，管理端 `/admin/`、API `/api/*`；CLI 覆盖为本地同源地址，保留现有运行时密钥。这个命令不创建云资源。

## 构建、校验与测试

```sh
bun run build
bun run preflight --artifacts
bun run test:integration
bun run test:tooling
```

`build` 先准备工具链、冻结安装依赖，执行 Schema 检查、Rust 单元测试和 Clippy，再顺序完成 WASM、严格类型检查、两个 Vite 应用、统一 Worker 本地打包与产物预检。WASM 摘要一致时复用已有产物；新的 WASM / Worker / 静态产物先写暂存目录，成功后替换，失败时保留之前的可用目录。只有全部步骤成功且源码未在构建中变化，才写入 `build/release.json`。该文件记录源码、迁移、锁文件、配置，以及 Worker 代码和静态资源两部分的 SHA-256，部署时再次核对。修改源码、绑定、迁移，或只执行局部 Vite / Worker 构建后，应重新运行完整 `build`。`build:cloud` 是兼容旧用法的别名，同样调用 `build`。

上述测试顺序直接使用同一套发布产物，适合发布验收。日常开发也可以运行 `bun run test`，但它会重建部分产物；之后应再次运行完整 `build` 才能执行发布预检。`test:e2e` 同样会完整构建，浏览器工具已安装后可直接执行 `node tests/browser.mjs` 保持现有发布产物。

两套 Vite 输出合并为一个静态资源目录 `apps/web/dist`：用户应用在根目录，管理应用在 `admin/`，其脚本、Web Worker 和 WASM 使用 `/admin/assets/` 前缀。该目录只含前端资源；没有 Pages Worker、Pages 配置或 `API` service binding。`apps/api/src/index.ts` 是唯一运行入口，直接处理 API、静态路由与 Cron。

`assets` 绑定名为 `ASSETS`，设置 `html_handling:none`、`not_found_handling:none`。已有静态文件优先由资产服务返回；`/api`、`/api/*`、`/s`、`/s/*`、`/admin` 强制先进入 Worker，防止静态文件覆盖 API 鉴权或后台跳转。未匹配的应用路径由 `web-assets.ts` 显式选择 `/index.html` 或 `/admin/index.html`，因此刷新后台深链仍进入后台，缺失脚本/WASM 则返回 404。`/admin` 跳转至 `/admin/`，保留查询参数。浏览器通过同源 `/api` 直接请求这个 Worker，没有额外代理 Worker。配置依据 [Static Assets 绑定](https://developers.cloudflare.com/workers/static-assets/binding/) 与 [路由顺序](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)。

订阅默认使用 `/s/{token}`，可通过 `SUBSCRIBE_PATH` 改前缀，需同时更新两份配置的 worker-first 路由；预检会检查一致性，详见 [短订阅](short-subscriptions.md)。

两端共享同域 HttpOnly 会话，普通用户访问后台会被拒绝，管理 API 始终校验管理员身份；`/admin/` 本身不是权限边界。同一浏览器标签页之间登录或退出会通知刷新身份，不广播凭据。要同时使用不同账号，应使用独立浏览器上下文。静态 `_headers` 与 Worker 生成的页面响应均设置 CSP 等安全响应头，详见 [官方响应头规则](https://developers.cloudflare.com/workers/static-assets/headers/)。

前端无需 `VITE_API_URL`。正式构建拒绝前端 `.env`、`.env.local`、`.env.production`、`.env.production.local` 及 `VITE_*` 环境覆盖；不会读取这些文件内容。服务端 Secrets 始终由 Cloudflare 运行时配置。`.assetsignore` 排除 Worker 代码、旧 Pages 元数据及环境文件；发布预检也拒绝静态目录中的旧 `_worker.js` 和 `_routes.json`。

业务测试使用真实 Miniflare/workerd、D1、KV 和已编译 WASM，每次建立临时数据库，通过 HTTP 验证接口。邮件测试使用模拟 Resend。`test:tooling` 使用隔离检出验证公共构建入口、工具链准备、失败中止和发布命令顺序；`tooling-runtime.mjs` 用真实 Wrangler 验证冻结 WASM 模块、单 Worker 的 Static Assets 路由、真实 API、Cookie/正文，以及本地 D1 导出和独立恢复。均不使用开发者现有数据库。

上游 Miniflare 发布日期与 workerd 依赖可能落后，仓库的 overrides 将测试 workerd 与 Wrangler 的兼容版本对齐。CI 构建一次，依次运行 Rust、业务、工具和浏览器回归，最后再次核对产物。外部客户端验证另由本机显式提供二进制：

```sh
bunx playwright install chromium
bun run test:e2e
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo bun run test:clients
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo bun run test:loopback
```

浏览器可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 使用已安装的 Chromium。回环测试还需 OpenSSL，所有实际 TCP / UDP 目标限定为本机地址；详见 [协议验证](protocols.md#验证)。

## 参考 CDT 的 Git 自动部署

与本地 CDT-Monitor 一样，由一个 Cloudflare Worker 连接 Git 仓库，构建脚本准备工具链，发布脚本自动准备资源、迁移并上线。Xboard 的用户页面、管理页面、API 和 Cron 全部在同一个 Worker 中，D1 / KV 是这个 Worker 的数据绑定；不创建或部署 Pages。

首次配置：

1. 将本仓库推送到自己的 Git 仓库。在 Cloudflare Workers & Pages 创建连接 Git 的 Worker，选生产分支 `main`，项目根目录为仓库根目录。
2. Worker 名称与根目录、`apps/api/wrangler.jsonc` 的 `name` 一致，默认 `xboard-api`。该名称为兼容现有连接而保留，实际承载整个站点。若更名，同步两份 Worker 配置和 Cloudflare 连接名称。
3. 设置下表中的构建命令、变量及凭据。账号先在 Dashboard 开通 workers.dev 子域名；或者自行配置已经绑定的 API 自定义域名。
4. 运行首次构建。脚本创建或复用 `xboard` D1 和 `xboard-api-CACHE` KV，自动填入资源 ID、统一 workers.dev 地址和允许的浏览器来源，执行迁移后以一次 `wrangler deploy` 同时发布 Worker 与静态资源。
5. 在该 Worker 的 **运行时 Variables and Secrets** 添加 `ADMIN_EMAIL`、`ADMIN_PASSWORD` 两个 Secret，保存部署配置后打开输出的管理端地址，用这组凭据登录一次。数据库中尚无管理员时才会创建首个管理员；没有默认账号。初始化成功后可删除这两个 Secret，后续直接使用数据库中的账号密码登录。

| 设置                                     | 值 / 用途                                          |
| ---------------------------------------- | -------------------------------------------------- |
| Build command                            | `bun run build`                                    |
| Deploy command                           | `bun run deploy`                                   |
| 非生产分支 Deploy command                | `bun run deploy --dry-run`，也可关闭非生产分支构建 |
| Build variable `NODE_VERSION`            | `26.13.1`，与 `.node-version` 一致                 |
| Build variable `BUN_VERSION`             | `1.4.5`，与 `packageManager` 一致                  |
| Build variable `SKIP_DEPENDENCY_INSTALL` | `1`，由构建脚本统一执行冻结安装                    |
| Build variable `CLOUDFLARE_ACCOUNT_ID`   | 目标账号 ID                                        |
| Build secret `CLOUDFLARE_API_TOKEN`      | 仅授权目标账号的部署 Token                         |
| Runtime secret `ADMIN_EMAIL`             | 首个管理员邮箱，自动去空白并转为小写               |
| Runtime secret `ADMIN_PASSWORD`          | 至少 12 字符，UTF-8 不超过 128 字节                |

部署 Token 需要目标账号的 **Workers Scripts: Edit、D1: Edit、Workers KV Storage: Edit**；需要查询账号 / workers.dev 设置时授予相应 **Account Settings: Read**。Cloudflare 自动提供的默认构建 Token 未必包含 D1、KV 权限，应在构建设置选择具备这些权限的自定义 Token。此流程不需要 Pages、CDN 清缓存或队列权限。使用自定义域名路由时再按所配置的 Zone 授权。不要将部署 Token 或管理员密码放入 Git、Wrangler `vars`、`VITE_*`、构建命令或前端环境变量；运行时 Secret 与构建 Secret 是不同配置入口。

构建入口先对齐 Bun、Rust stable 和 wasm-pack，使用冻结依赖安装，验证 SQL、Rust 测试、Clippy，最后构建 WASM、类型检查与三个应用。根 `wrangler.jsonc` 只用于 Cloudflare 的项目发现；实际发布配置由 `apps/api/wrangler.jsonc` 生成，包含唯一 Worker 的代码、静态目录、D1、KV 和 Cron。必须使用上面的 Deploy command。Cloudflare Git 集成与构建设置见 [官方 Builds 文档](https://developers.cloudflare.com/workers/ci-cd/builds/) 和 [构建配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)，版本覆盖与跳过自动安装见 [构建镜像](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)。

初始管理员的创建及审计在同一个 D1 事务内；并发首次登录只创建一个账号。初始化邮箱不可通过普通注册抢占；已有普通账号不会被提升，已有管理员不会被覆盖。初始化完成后改密、封禁或撤销管理员角色均以数据库为准，旧 Secret 不会恢复权限。旧库导入应先于首次管理员登录；如已有管理员，沿用已有账号。

生产建议使用 Workers Paid。完整密码验证和较大订阅渲染不以免费版 10ms CPU 为上线保证；本地测试不能证明云端 CPU 配额或实际容量。

### 自动发布的行为与重试

本地也可使用同一套流程；通过受控环境提供 Cloudflare 账号与 Token 后运行：

```sh
bun run build
bun run deploy --dry-run
bun run deploy
```

`--dry-run` 不需要 Cloudflare 凭据，不发起 Cloudflare 资源请求、不创建资源、不迁移、不上传，只检查完整产物摘要及冻结 Worker 的真实 Wrangler 打包。实际发布先完成本地校验，再访问账号；所有运行文件和迁移固定在临时快照中。正式执行会再次校验已解析绑定，应用远端迁移后，一次发布冻结的 Worker 代码、WASM 和静态资源。非 `main` 的 Cloudflare 构建禁止实际生产发布。

已存在资源按账号内的精确名称复用；已填写 ID 时核对归属和 D1 名称。存在重名 KV 时要求显式 ID，避免选错数据库或缓存。创建成功但响应丢失时再次查询已有资源；后续执行可安全复用已完成的资源。`build/deployment.json` 记录资源 ID、实际地址、发布摘要及 `prepared` / `deployed` 状态，不含 Token 或管理员密码。CI 临时工作区消失不影响再次按名称发现资源。

数据库迁移与 Worker 发布不是一个数据库事务；Worker 代码和绑定的两套前端静态资源随同一次 Worker 发布更新。失败时脚本报出阶段，保留已创建资源、已执行迁移和已发布应用；修复后重跑，不自动删除资源或回滚数据库。本项目尚未发布，已移除内部旧版升级链；应使用空数据库首次安装。如果本地保留了此前开发数据库，请另建开发状态目录或先导出保存，不应将这两份基线叠加到旧结构。

### 自定义域名与旧配置升级

默认无需回填资源 ID 或修改示例域名，发布脚本使用该 Worker 的 workers.dev 地址，同时设置 `APP_URL`、`API_URL` 和 `ALLOWED_ORIGINS`。使用自定义域名时，先将域名绑定到这个 Worker，再将 `APP_URL`、`API_URL` 都配置为该 HTTPS origin；两者不能指向不同站点。地址不能包含路径、凭据、端口或通配符。脚本不会自动创建 DNS 记录。

旧的 Pages 配置、Pages API 请求、服务绑定和 `deploy:api` / `deploy:web` 独立发布命令已移除。构建会替换旧静态产物，移除遗留路由函数。已经创建的旧云资源不会被脚本删除；如原前端域名指向 Pages，需将域名改为绑定此 Worker。当前没有实际执行过云端迁移或删除。

订阅与节点使用同一站点的 `/api/v1/client/*`、`/api/v1/server/*`、`/api/v2/server/*` 路径。建议为节点生成独立 token；旧 UniProxy 共享 token 可设置 `NODE_TOKEN` Secret。邮件使用 `RESEND_API_KEY` Secret 与已验证的 `MAIL_FROM` 发件地址，开启验证前先确认真实送达。

远端备份与管理员 CLI 仍要求配置中填写真实 D1 / KV ID 和统一生产 origin；从部署记录或 Cloudflare 资源页读取后填写。日常发布统一执行 `bun run deploy`，没有分开上传前后端的命令。

## 人工运维与数据库备份

以下为已显式填写资源 ID 和统一生产域名的人工运维流程。配置完成后重新构建，检查资源 ID、地址与产物，再预演完整发布：

```sh
bun run build
bun run preflight --production
bun run deploy --dry-run
```

生产预检检查统一域名、资源 ID 形状、Static Assets 绑定和产物摘要，不访问 Cloudflare 账号，不读取 Secrets，不证明资源真实存在、绑定权限正确或自定义域名已生效。统一 dry run 用仓库锁定的 Wrangler 校验冻结 JavaScript/WASM 模块和静态资源目录。上述命令不应用远端迁移或执行部署。

升级前阅读迁移并导出数据库。备份工具必须显式指定作用域与输出路径，默认不会访问远端：

```sh
bun run db:backup --local --out /secure/backups/xboard-local.sql
# 由维护者显式执行，只读取远端数据库：
bun run db:backup --remote --out /secure/backups/xboard-before-upgrade.sql
```

导出 SQL 与相邻 `.sql.json` 摘要文件权限为 `0600`，新建目录权限为 `0700`，已有文件不会覆盖。摘要包含格式版本 `xboard-d1-tables-data-schema-v1`。脚本按 SQL 语句边界流式整理为「全部建表 → 数据 → 索引 / 触发器」，保留引号、换行与业务正文；导入数据时不执行业务触发器，避免权益与流量被二次计算。全部外键推迟到恢复事务提交时校验。本地回归验证用户权益、续费码及使用记录、流量、机器负载、公告图片/标签/弹窗、多语言知识库和触发器完整恢复，恢复后重试兑换与流量报告只生效一次。

当前 Wrangler 的 `d1 export` 不支持 `--persist-to`，因此备份脚本明确拒绝此参数，`--local` 仅导出 `apps/api/.wrangler/state` 对应数据库。备份包含账号、凭据哈希、令牌和财务历史，应放在版本库之外并加密保存。SQL 文件存在不等于恢复已验证；在独立本地目录恢复并核对数据，再开展生产升级：

```sh
bunx wrangler d1 execute DB --local --persist-to /tmp/xboard-restore-check \
  --config apps/api/wrangler.jsonc --file /secure/backups/xboard-before-upgrade.sql
```

恢复目录必须为空或专用于恢复演练，使用完整 `--file` 执行，不手动拆成独立事务；然后执行 `PRAGMA foreign_key_check` 并检查关键业务数量和权益。工具不提供自动远端恢复或数据库回滚，远端导出/恢复尚未实际验收，不能用本地结果代替云端演练。后续正式发布后再新增顺序迁移，不改写已发布基线；数据库迁移与 Worker 部署不是跨服务原子事务，部署失败时已经成功的迁移不会自动撤回。

完成验证后，维护者显式执行实际发布：

```sh
bun run deploy
# 已有管理员时省略；也可通过运行时 Secret 初始化
bun run admin:create --remote
```

发布先校验完整摘要，将 Worker、WASM、静态资源和迁移复制到临时快照，执行 `wrangler deploy --dry-run --no-bundle`。验证通过后创建或复用资源，应用远端迁移，上传同一个 Worker 及其静态资源；结束时删除临时发布目录。管理员 CLI 创建需要显式 `--remote` 及环境变量，无默认凭据。

## 后台任务与节点

部署后在管理端「后台任务」确认 Cron 执行时间和积压。首次执行前显示「尚未执行」，必要时可手动运行一个批次；单项失败不阻断其它任务。租约、退避、批次上限和清理容量见 [后台任务说明](operations.md)。

节点 API Host 指向该 Worker 的站点域名，Node ID 使用管理端 ID；`node_type` 兼容 VMess 的 `v2ray`、Hysteria2 的 `hysteria`。核对服务端监听 `server_port` 与用户连接 `port`。建议每 60 秒拉取配置 / 用户和上报流量，重试保持 `X-Report-Id`，每批最多 500 个用户。证书续期、节点重启、真实代理连接、限速与在线设备限制执行由节点端负责。

启用注册邮件验证前，先验证真实邮件送达。开发环境不发送邮件；`bun run mail:preview` 仅查看本地待发验证码，见 [身份流程](identity.md)。从当前 Xboard 导入时先按 [导入预检](migration.md) 导出约定 JSON，导入仅面向业务空库。源库由操作者保留，本项目不接收订单、余额或工单数据。
