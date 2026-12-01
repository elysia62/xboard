# 定时任务与恢复

Cloudflare Cron 每五分钟顺序执行三个独立任务。每个任务先在 D1 原子取得租约，记录结果后释放；单任务失败不会阻断后面的任务。管理员也可在任务页运行单个有界批次。

| 任务名          | 内容                                                         | 单次边界                           |
| --------------- | ------------------------------------------------------------ | ---------------------------------- |
| `traffic_reset` | 对到达重置日期且仍有有效有限期权益的用户重置流量             | 20 名用户；异常日期单独计数并继续  |
| `cleanup`       | 删除过期会话、登录限频桶、过时在线设备及超过 30 天的流量明细 | 临时表各 200 条；流量明细 1,000 条 |
| `mail`          | 清理过期验证码和邮件正文，尝试投递持久队列                   | 每类清理最多 200 条，投递最多 3 封 |

损坏的日期/锚点记录固定 `invalid_reset_schedule` 分类，并退避一小时，避免异常记录持续占据队列前排。成功重置或新的权益分配会清除旧诊断。流量明细超过 30 天后分批删除；每日汇总、报告幂等批次、权益历史与审计长期保留，详见 [流量记录保留](traffic-retention.md)。

## 状态与手动运行

`GET /api/v2/admin/system/status` 返回 `database`、`mail_configured`、`pending_mail`、`failed_mail` 和以下结构：

```ts
{
  server_time: number;
  jobs: Array<{
    job: "traffic_reset" | "cleanup" | "mail";
    status:
      "never" | "running" | "succeeded" | "partial" | "failed" | "abandoned";
    last_started_at: number | null;
    last_finished_at: number | null;
    duration_ms: number | null;
    last_error_code: string | null;
    counts: Record<string, number>;
    consecutive_failures: number;
    total_runs: number;
    total_failures: number;
    lease_until: number | null;
    running: boolean;
  }>;
  backlog: Record<string, { count: number; capped: boolean }>;
}
```

积压项为 `traffic_resets`、`invalid_reset_schedules`、`expired_sessions`、`expired_login_attempts`、`stale_online_devices`、`expired_traffic_events`、`pending_mail`、`failed_mail`、`pending_notifications`、`pending_campaigns`。每项最多查看前 1,001 条匹配记录，计数显示上限 1,000；`capped=true` 表示“1,000+”。剩余过滤条件可能检查更多索引候选行。`duration_ms` 是墙钟耗时，不是 Workers CPU 时间。

`succeeded` 表示本批函数执行结束，`partial` 表示部分用户重置失败，`failed` 表示函数或数据库操作失败。邮件供应商失败会保存在 outbox 中等待重试，因此任务执行完成不等于全部邮件已发送，需一起查看积压。开发环境只清理与预览邮件，不投递。

```text
POST /api/v2/admin/system/jobs/run
{"job":"cleanup"}
```

返回 `{data:{job,run_id,status,counts,error_code}}`。结果状态可为 `succeeded/partial/failed/skipped`；失败或跳过仍使用 HTTP 200，应按任务状态展示。有效租约被占用时为 `job_busy`，手动冷却时为 `job_cooldown`，旧执行者失去租约时为 `lease_lost`。只支持表中三个任务名，未知任务返回 422。每次手动调用记录审计。

`counts` 常见字段包括 `processed/failed`、`sessions_deleted/login_attempts_deleted/online_devices_deleted/traffic_events_deleted`、`backlog_before/backlog_after` 及对应 `backlog_capped_*`。`cleanup` 的前后积压仅指超过 30 天的流量明细，其它待清理记录分别在状态页显示。并发业务会改变积压，不能用前后差值推断准确处理数量。

## 租约与历史

租约有效期 300 秒，owner 为随机 UUID。领取、把过期运行标成 abandoned、插入本次运行属于一个 D1 batch。完成操作必须匹配当前 owner，旧执行者不能释放接管者租约或覆盖新结果。手动运行每任务冷却 30 秒；Cron 不受手动冷却影响。流量重置和邮件另有各自的幂等约束。

`job_state` 每个现行任务一行，首次运行时建立。`job_runs` 每个现行任务保留最近 100 条完成记录，每次最多删除额外 200 条；三类任务通常共 300 条完成历史，活动记录另计。首次安装只包含这三类任务，不创建商业或工单任务。

日志只写固定错误分类、计数、随机编号与时间，不写异常正文、SQL 参数、邮箱、邮件内容、凭据或完整 URL。D1 整体故障可能无法记录状态，Worker 仅记录 `job_monitor_failed` 分类并继续其他任务。

## 有界清理

临时记录每五分钟每表最多处理 200 条；流量明细每轮最多 1,000 条，默认调度理论上限为每天 288,000 条。执行延迟、失败与资源限额会降低实际吞吐；清理查询使用时间索引，流量明细删行与索引维护也消耗 D1 写入。积压持续增长时应调整安全批次、调度频率或资源配额，不能简单移除 `LIMIT` 做全表删除。

邮件清理会分批标记过期任务并清除地址/标题/正文，删除过期超过一天的验证码、过期超过一小时的冷却桶、创建超过七天且已经终态的 outbox。积压会推迟物理删除，但过期验证码立即不可用、过期邮件不会被领取发送。供应商单次请求超时 10 秒，最多串行投递三封；客户端超时后应先刷新状态，使用当前租约和队列判断恢复进度。

恢复时检查配置、D1 状态与队列分类，修复后运行一个批次并刷新。不要删除流量幂等证据或强制清除仍有效的租约。`node tests/operations.mjs` 验证独立 workerd/D1 下的授权、有界处理、抢租约、接管、错误分类、历史上限和故障隔离。
