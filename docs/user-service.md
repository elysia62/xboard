# 管理员分配与调整权益

管理端「用户管理 → 权益详情」读取和修改套餐、权限组、到期时间、流量额度、限速、设备上限及重置策略。明确点击「使用套餐默认值」才会覆盖自定义额度与限额；选择套餐不会隐式修改这些值。日期输入统一 UTC。

一次分配是独立的权益变更，增加 `service_generation` 与 `config_version`，保存不可变前后快照并写入管理员审计。用户之后通过兑换码延长同套餐权益，详见 [分配与续费](managed-service.md)。

## API

以下路径相对 `/api/v2/admin`，均要求有效管理员会话。

- `GET /user/fetch` 与 `GET /user/detail?id=123`：返回身份和权益，不含密码、订阅 token、节点 UUID 或财务字段。
- `POST /user/update`：接受 `{id,banned}` 封禁操作，或下方完整权益输入；两种输入不能混用，未知字段返回 422。
- `GET /user/serviceHistory?id=123&page=1`：每页 50 条，返回操作者、原因、请求编号及 `before / after` 权益快照。旧记录只投影仍有效的权益字段。

```json
{
  "id": 123,
  "config_version": 8,
  "request_id": "95548a6c-4e09-4829-b7bd-d923936fdadb",
  "note": "为此账户分配一个月服务",
  "plan_id": 2,
  "group_id": 1,
  "transfer_enable": 107374182400,
  "expired_at": 1806537600,
  "speed_limit": 100,
  "device_limit": 3,
  "reset_traffic_method": "monthly",
  "reset_usage": false
}
```

流量以字节计，速率以 Mbps 计；限速和设备上限为零表示不限。不限时权益使用 `expired_at:null`，必须选择 `reset_traffic_method:never`。有效期不得超过未来 100 年。非空套餐必须指定权限组，管理员可使用不同于模板默认值的权限组和限额。

撤销权益需提交 `plan_id:null, group_id:null, transfer_enable:0, expired_at:0, speed_limit:0, device_limit:0, reset_traffic_method:never, reset_usage:true`。撤销后仍可登录管理账户和查看指南，但不能获得节点授权。封禁会撤销登录会话；不能封禁当前操作管理员。

## 并发与重试

D1 `user_service_change` 触发器在一次事务中检查管理员身份、用户版本和套餐容量，然后读取实时流量、记录快照、修改权益并写入审计。首次安装基线只创建权益规则，不含财务冻结状态。

相同请求编号、相同操作者与完全相同请求重试只执行一次。更换内容、用户或操作者后复用编号返回 409，旧 `config_version` 也返回 409。较早请求的延迟重试只返回历史成功，不会覆盖之后的新状态。失败事务不会留下部分权益、历史或审计。

`reset_usage:false` 保留事务执行时的上传和下载计数，因此不会丢弃页面打开后新到达的流量。额度可低于已用量，节点按超额规则拒绝接入。有效同套餐、策略不变且不清零时保留原日历锚点；换套餐、换策略、恢复过期权益或明确清零时安排新周期。永久权益或无有效权益不安排自动重置。

清零增加 `traffic_epoch`，重试不会再次清除其后产生的流量。新增有效成员与过期兑换续费共用容量事务，已有有效成员编辑不重复占位。详见 [套餐容量](plan-capacity.md)。

## 验证

`node tests/user-admin.mjs` 验证管理权限、秘密字段隔离、八次同请求并发、操作者归属、版本冲突、实时流量保留、UTC 锚点、清零重试、容量竞争、撤销、输入边界、不可变历史及注入故障后的完整回滚。所有测试使用隔离的 workerd/D1，禁止外部请求。
