# 注册与邮箱策略

账户注册只处理身份信息。新账户没有套餐、权限组或流量额度，需要管理员分配权益；续费使用管理员发放的兑换码。邀请注册和注册试用已经移除，没有可重新启用这些功能的模式开关。

## 配置与接口

`GET /api/v2/admin/config/fetch` 返回当前设置。`POST /api/v2/admin/config/save` 使用严格输入，接受 `site_name`、`registration_open`、可选 `email_verify_required`、`reset_traffic_method` 和以下白名单字段。未知或已退役参数返回 422；读取结果中的 `mail_available` 是状态，保存时不要回传。

| 字段                     | 默认值                       | 行为                                                                                |
| ------------------------ | ---------------------------- | ----------------------------------------------------------------------------------- |
| `registration_open`      | `true`                       | 关闭后拒绝新注册与注册验证码申请，已有账户仍可登录、找回密码及确认邮箱              |
| `email_verify_required`  | 沿用 `EMAIL_VERIFY_REQUIRED` | 开启后注册必须原子消费有效邮箱验证码；生产需先配置邮件服务                          |
| `email_whitelist_enable` | `false`                      | 开启后只允许名单中的完整邮箱域名，名单不能为空                                      |
| `email_whitelist_suffix` | `[]`                         | 最多 100 个完整 ASCII 域名，去空白、转小写、去重；不接受网址、`@`、通配符或末尾的点 |

名单中的 `example.com` 允许 `a@EXAMPLE.COM`，不允许 `a@evilexample.com`、`a@example.com.evil` 或 `a@sub.example.com`。子域名需单独添加，国际化域名使用 ASCII/Punycode。关闭限制保留后台名单；公开配置把禁用的名单返回为 `[]`。

`GET /api/v1/guest/comm/config` 返回站点名称、注册开关、白名单、验证码要求和邮件可用状态。

```text
POST /api/v1/passport/comm/sendEmailVerify
{"email":"new@example.com","purpose":"register"}

POST /api/v1/passport/auth/register
{"email":"new@example.com","password":"a-long-unique-password","email_code":"123456789012"}
```

验证码不强制时可以省略 `email_code`；主动提供时仍会验证。成功注册返回 HTTP 201、`{"data":true}`。密码至少 12 个字符且 UTF-8 不超过 128 字节。注册与验证码申请都使用严格 schema，不接受邀请码等已移除字段。

开发环境邮件仅进入 D1 outbox，通过 `bun run mail:preview --local` 查看；HTTP 没有读取验证码的端点。邮件恢复和会话撤销详见 [身份与邮件](identity.md)。

## 原子注册

首次安装基线包含 `account_registration`，新注册在一个 D1 batch 中消费验证码、创建用户、插入注册事件并清除邮件正文。无验证码时仍在同一事务中创建用户与事件。

注册事件触发器重新检查配置版本、注册开关、邮箱完整域、验证码要求以及初始账户状态。配置在 HTTP 校验之后变化会返回 `registration_policy_changed`，整个事务回滚，用户不会部分创建，验证码也不会部分消费。已验证的验证码仍受原有效期及尝试次数限制，回滚不会延长有效期。

验证码队列另有 D1 守卫，在 challenge 插入时重新检查注册开关与完整邮箱域。直接导入或管理员建立账户不伪造公共注册事件。历史 `registration_event` 保留只读，基础注册时间与验证要求复制到新表；新流程不读取其中的旧业务字段。

| 错误码                          | HTTP | 处理                               |
| ------------------------------- | ---- | ---------------------------------- |
| `registration_closed`           | 403  | 暂未开放注册                       |
| `registration_email_domain`     | 422  | 使用名单中完整域名的邮箱           |
| `invalid_email_code`            | 422  | 验证码无效、过期、已消费或尝试过多 |
| `registration_policy_changed`   | 409  | 设置已变化，刷新规则后重试         |
| `registration_email_unverified` | 422  | 完成邮箱验证后注册                 |
| `email_exists`                  | 409  | 邮箱已注册，请登录或找回密码       |

## 验证

`node tests/registration.mjs` 在独立真实 workerd/D1 中验证域名精确匹配、设置校验、注册关闭、验证码并发一次消费、注册事件不可变以及事务中途配置变化的完整回滚。测试只读取隔离数据库中的本地邮件预览，禁止出站请求。`tests/noncommercial.mjs` 另外检查已移除参数不能重新启用旧功能。
