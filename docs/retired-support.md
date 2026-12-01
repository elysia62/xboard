# 不实现的支持类功能

按当前范围，工单、私有附件和可编辑邮件模板不实现。前后台页面、导航、共享组件、SDK、API 路由和模板运行模块没有相应入口，也没有重新启用开关。已认证访问 `/ticket/*`、管理员 `/mail/template/*`、用户 `/getStat` 返回 404。后台统计与客户端功能声明不包含工单，通知偏好不接受 `ticket_reply`。

当前项目尚未发布，数据库已改为全新安装基线：不创建 `v2_ticket`、`v2_ticket_message`、`ticket_attachment`、`v2_mail_template`，没有附件计数列、工单通知类型及冻结旧表的触发器。无需建立旧支持类历史或执行退役升级。已有本地开发状态保留原样，重新验证应选新的隔离目录，见 [数据库说明](database.md)。

基础注册、密码找回、邮箱验证继续使用固定文案；到期和流量提醒使用固定文案；经用户同意的公告邮件队列继续可用。邮件请求使用固定幂等 payload，重试保持原内容。管理员权益变更、用户归档和兑换等有效业务的审计保护继续保留。

```sh
bun run build
node tests/retired-support.mjs --browser
node tests/workflows.mjs
node tests/user-operations.mjs --browser
node tests/tooling-runtime.mjs
```

回归验证支持类表和列不存在、数据库拒绝工单通知、API 返回 404、双端没有入口，以及固定身份/提醒邮件、权益分配和归档审计仍然正常。测试中的邮件服务是本地模拟，不外发邮件。备份恢复覆盖实际保留的业务表和不可变历史，不再构造未实现功能的历史数据。
