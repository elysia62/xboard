# 注册策略

管理员在「系统配置 → 站点设置」管理「停止新用户注册」，在「安全设置」管理「邮箱后缀白名单」。登录页面只提供帐号登录。开放注册时，`POST /api/v1/passport/auth/register` 接受 `email` 和 `password`，创建成功返回 HTTP 201。密码至少 12 个字符，UTF-8 编码最多 128 字节。

`GET /api/v1/guest/comm/config` 公布注册状态和启用的邮箱域名名单。`email_whitelist_suffix` 使用完整域名，每个域名精确匹配，忽略大小写。开启 `email_whitelist_enable` 时须填写至少一个域名。关闭注册后，已有用户仍可登录。

注册时，Worker 在同一笔 D1 事务中创建用户和 `account_registration` 记录。数据库在提交前核对实时设置版本、注册开关、邮箱域名和初始账户状态。设置已变化返回 409，注册关闭返回 403，邮箱域名不在名单中返回 422。重复邮箱返回 409。新注册用户由管理员另行分配订阅计划。

`node tests/registration.mjs` 在临时 D1 中检查上述策略、并发注册和提交时设置变化的回滚。
