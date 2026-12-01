# 不实现的支持类功能

按当前范围，工单、私有附件、可编辑邮件模板、自动到期/流量邮件提醒和管理员邮件群发不实现。前后台页面、导航、共享组件、SDK、API 路由和模板运行模块没有相应入口，也没有重新启用开关。已认证访问 `/ticket/*`、管理员 `/mail/template/*`、用户 `/getStat` 返回 404。后台统计与客户端功能声明不包含工单。用户 `/notification/preferences` 与管理员 `/mail/campaign`、`/mail/campaigns`、`/mail/cancel` 同样返回 404。

当前项目尚未发布，数据库已改为全新安装基线：不创建 `v2_ticket`、`v2_ticket_message`、`ticket_attachment`、`v2_mail_template`、`notification_preferences`、`notification_event`、`notification_scan`、`mail_campaign`，没有附件计数列、工单通知类型及冻结旧表的触发器。无需建立旧支持类历史或执行退役升级。已有本地开发状态保留原样，重新验证应选新的隔离目录，见 [数据库说明](database.md)。

基础注册、密码找回 API 与邮箱验证继续使用固定文案；登录页面不提供注册或找回入口。邮件请求使用固定幂等 payload，重试保持原内容。管理员权益变更、用户归档和兑换等有效业务的审计保护继续保留。

```sh
bun run build
node tests/retired-support.mjs --browser
node tests/workflows.mjs
node tests/user-operations.mjs --browser
node tests/tooling-runtime.mjs
```

回归验证支持类表和列不存在、提醒阈值不产生通知邮件、API 返回 404、双端没有入口，以及固定身份邮件、权益分配和归档审计仍然正常。测试中的邮件服务是本地模拟，不外发邮件。备份恢复覆盖实际保留的业务表和不可变历史，不再构造未实现功能的历史数据。
