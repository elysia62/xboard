# Cloudflare 部署

## 连接 Git

在 Cloudflare Workers & Pages 创建 Worker，连接 GitHub 仓库 `elysia62/xboard`。

| 设置           | 值               |
| -------------- | ---------------- |
| Worker 名称    | `xboard`         |
| 生产分支       | `main`           |
| 项目根目录     | 仓库根目录       |
| Build command  | `bun run build`  |
| Deploy command | `bun run deploy` |

在 **Settings → Build** 关闭非生产分支构建，只发布 `main`。构建触发设置由 Cloudflare 控制台管理。[官方构建配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)

Node 版本读取 `.node-version`，Bun 版本读取 `package.json` 的 `packageManager`。构建脚本安装依赖、准备 Rust/WASM 工具链并完成检查，无需额外填写版本或跳过依赖安装的变量。[官方构建镜像说明](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)

## 账号与权限

Cloudflare Git 构建提供部署凭据，Wrangler 负责识别账号，无需手填账号 ID。**Settings → Build → API token** 中的构建 Token 需要 Workers Scripts、D1、Workers KV Storage 的编辑权限。

部署脚本按名称创建或复用 `xboard` D1，执行未应用的迁移，再发布 Worker。`CACHE` KV 由 Wrangler 自动创建、绑定，后续部署沿用已有绑定，无需回填资源 ID。[Wrangler 自动配置资源](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)

站点及订阅地址默认使用当前访问域名。部署完成后，打开 Wrangler 输出或 Cloudflare 控制台显示的 Worker 地址。业务地址和订阅路径保存在 D1，无需填写 Worker 环境变量。

## 首次登录

部署成功后，在 Worker 的 **Settings → Variables and Secrets** 添加两个运行时 Secret：

| 名称             | 值                                        |
| ---------------- | ----------------------------------------- |
| `ADMIN_EMAIL`    | 管理员邮箱                                |
| `ADMIN_PASSWORD` | 至少 12 字符、UTF-8 不超过 128 字节的密码 |

保存后访问 `https://你的域名/admin/`，使用上述凭据登录。空管理员库会自动创建首个管理员；已有账号不覆盖。初始化完成后可删除这两个 Secret。

创建权限组、套餐和节点，再给用户分配套餐。续费码用于延长已有套餐。

## 后续配置

- 自定义域名：绑定到同一个 Worker 即可。需要固定站点地址、API 地址或允许额外跨域来源时，在后台「系统设置」填写并保存到 D1；地址留空时使用当前访问域名。
- 订阅路径：在后台「系统设置」修改，默认 `s`，详见 [短订阅地址](short-subscriptions.md)。修改立即影响后续请求，无需重建或重新部署。
- 邮件：配置 `RESEND_API_KEY` Secret 和已验证的 `MAIL_FROM` 发件地址，详见 [身份与邮件](identity.md)。
- 节点：API Host 使用站点域名，节点 ID 和密钥在管理端获取，详见 [节点接口](node-v2.md)。
- 定时任务：在管理端「后台任务」查看执行状态，详见 [任务说明](operations.md)。

运行环境默认生产，无需设置 `ENVIRONMENT`。首次管理员和邮件密钥继续使用运行时 Secrets。
