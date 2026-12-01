# 邮箱验证、密码恢复与邮件任务

注册可选要求邮箱验证码，找回密码始终通过邮箱验证码验证所有权。每个验证码为使用 Web Crypto 拒绝采样生成的 12 位数字，10 分钟有效，最多尝试 5 次。验证码凭据表只保存带挑战 ID、邮箱和用途的 SHA-256 摘要；邮件正文仅在待发送的 outbox 中短暂保存，发送完成、验证码消费、失效或永久失败后清除。

## 配置

| 配置                    | 位置                              | 作用                                                                |
| ----------------------- | --------------------------------- | ------------------------------------------------------------------- |
| `EMAIL_VERIFY_REQUIRED` | Worker 环境变量，`true` / `false` | D1 尚无设置时，是否要求注册验证码，默认 false                       |
| `email_verify_required` | D1 系统设置，可在管理端修改       | 优先于环境变量的注册验证开关                                        |
| `MAIL_FROM`             | Worker 环境变量                   | 已在 Resend 验证的发件邮箱，例如 `Xboard <account@your-domain.tld>` |
| `RESEND_API_KEY`        | Worker Secret                     | Resend 发送凭据                                                     |
| `ENVIRONMENT`           | Worker 环境变量                   | `development` 只保留本地预览，永不发送外部邮件；生产需完整邮件配置  |

邮件验证开关只影响新注册，不会将旧账户突然锁出。现有账户可在安全设置中确认邮箱。注册不开启验证时，密码找回仍要求真实验证码。

公共配置接口返回 `email_verify_required` 和 `mail_available`；没有可用邮件配置时发送验证码返回 503。启用生产注册验证前应先配置并验证邮件服务，以免新用户无法注册。

## Git 部署的首个管理员

API Worker 可配置运行时 Secrets `ADMIN_EMAIL` 与 `ADMIN_PASSWORD`。首次使用正确凭据登录时，仅在数据库尚无管理员且从未完成初始化的情况下，原子创建管理员及审计记录；并发登录只创建一次。不提供默认凭据，初始化邮箱保留、不允许普通注册占用，现有普通用户不会被提升权限。

初始化后密码始终来自数据库，旧 Secret 不能绕过改密、封禁或撤销角色。已有管理员时初始化不执行。完成后可删除两个 Secret，未来添加管理员仍通过显式运维工具。CLI 的 `XBOARD_ADMIN_EMAIL` / `XBOARD_ADMIN_PASSWORD` 为本机工具变量，与运行时 Secret 分开；详见 [部署](deployment.md)。

## API

```text
POST /api/v1/passport/comm/sendEmailVerify
{"email":"user@example.com","purpose":"register"}

POST /api/v1/passport/auth/register
{"email":"user@example.com","password":"至少12字符的密码","email_code":"123456789012"}

POST /api/v1/passport/comm/sendEmailVerify
{"email":"user@example.com","purpose":"reset_password"}

POST /api/v1/passport/auth/forget
{"email":"user@example.com","password":"新的至少12字符密码","email_code":"123456789012"}
```

发送接口对不存在、已存在、被封禁或处于单邮箱冷却期的账户返回同样的成功响应，不通过找回密码接口泄露邮箱是否注册。IP 限流命中返回 429，与账户是否存在无关。注册仍沿用已有邮箱返回 409 的业务语义。

验证码发送每 IP 最多 10 次 / 15 分钟、每邮箱最多 5 次 / 小时，相同邮箱同用途 60 秒冷却。邮箱和 IP 限流桶在 D1 以摘要保存。发送新验证码会取消同用途旧挑战和待发邮件，避免多封有效码混用。

已登录账户接口：

```text
GET /api/v1/user/emailStatus
# data: {email, verified, verification_required, mail_available}

POST /api/v1/passport/comm/sendEmailVerify
{"email":"当前账户邮箱","purpose":"verify_email"}

POST /api/v1/user/verifyEmail
{"email_code":"123456789012"}
```

`verify_email` 必须通过 Cookie 或 Bearer 登录，目标邮箱必须与当前用户一致。确认后撤销全部会话，用户需重新登录。

成功找回密码会同时更新密码、标记邮箱已确认、撤销全部会话，并轮换订阅 token 与节点 UUID。因此用户需要重新登录并更新订阅链接；旧代理凭据将在节点下次拉取用户时失效。

## 原子消费与并发

验证码校验先通过 D1 `UPDATE ... RETURNING` 原子增加尝试次数。有效验证码的最终消费、创建账户 / 更新密码、会话撤销和邮件正文清理放入一个 D1 batch，通过每次请求独立的 `consumed_by` 标识绑定后续写入。

并发使用同一验证码最多一个请求能领取挑战，其余请求无法变更账户。登录插入 session 时再次匹配已验证的密码哈希，避免“验证旧密码之后、重置已完成之前”产生的新会话越过密码重置。用户自行修改密码也采用条件更新和原子会话撤销。

## Outbox 与 Resend

`email_challenge` 保存验证码挑战；`email_send_cooldown` 保存原子发送冷却；`mail_outbox` 保存发送状态、重试时间、租约、provider ID 和临时正文。

发送请求先将挑战与邮件任务持久化，然后通过 `waitUntil` 尝试投递；Cron 继续处理未完成任务，`waitUntil` 不是持久化保障。每批最多领取 3 封，租约 60 秒，最多投递 5 次；网络错误、5xx、408、409、429 会指数退避重试，最终仍受验证码 10 分钟有效期限制。

Resend 请求使用固定 `Idempotency-Key: xboard-email/<outbox id>`，发件人、收件人、主题和正文在创建任务时冻结，重试不会因后来修改系统设置而改变请求。发送成功但响应丢失时，后续使用同一幂等键请求，避免二次发送。Resend 官方幂等键保留 24 小时，本项目任务寿命短于该窗口。[Resend 幂等说明](https://resend.com/docs/dashboard/emails/idempotency-keys/)

响应日志不包含邮件正文、验证码、邮箱或 provider 原始错误体。终态任务清除正文和收发件人，保留不含正文的处理结果；失效挑战超过一天、终态 outbox 元数据超过七天后进入有界清理，每类单次最多 200 条。积压可能延迟物理删除，但过期验证码和邮件立即停止使用；批次及监控见 [后台任务](operations.md)。

## 本地测试

开发模式不需要 Resend key，不会调用外部邮件 API。发送请求后只可通过显式本地 CLI 查看未过期邮件：

```sh
bun run setup:local
bun run dev
# 在页面申请验证码后，在另一个终端执行：
bun run scripts/mail-preview.ts --local
```

CLI 只接受 `--local`，不支持远程预览，也没有可公开访问的 HTTP 验证码页面。预览会显示邮件里的验证码，避免将终端输出贴到公开日志。

集成测试独立打包到系统临时目录，创建真实 Miniflare D1 / KV，并通过 mock Resend 验证投递，不触碰开发者已有数据库或实际发送邮件：

```sh
node tests/identity.mjs
```

测试覆盖强制与可选验证、注册并发消费、找回密码不枚举账户、验证码错误次数与过期、会话和订阅凭据撤销、供应商失败重试、并发租约、已送达但响应丢失、开发预览与正文过期清理。

## 会话管理

成功登录最多保留 20 个有效面板会话，当前会话有明确标识；支持单独撤销与退出其他会话。改密、邮箱确认和当前会话撤销后前端会提示重新登录。面板会话数量与代理设备限制独立，详见 [会话流程](workflows.md#面板登录会话)。
