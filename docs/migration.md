# Xboard 旧库导入

`scripts/import-xboard.ts` 将约定 JSON 转换成参数已转义的原子 D1 SQL。默认仅预检和生成文件；只允许显式 `--apply --local` 写入业务空库，不直接执行 MySQL dump，不支持自动远端导入。

权限组名称与管理端一致，使用 2–50 个英文字母、数字、汉字（U+4E00–U+9FA5）、下划线或连字符。节点可导入文本标识 `code`，同一协议中重复的标识会导致导入失败。

## 导出合同

```json
{
  "format": "xboard-export-v1",
  "exported_at": 1800000000,
  "source_timezone": "UTC",
  "units": {
    "plan_transfer_enable": "GiB",
    "user_traffic": "bytes",
    "timestamps": "unix_seconds"
  },
  "default_reset_traffic_method": 1,
  "server_push_interval": 120,
  "server_pull_interval": 120,
  "groups": [{ "id": 1, "name": "会员" }],
  "plans": [
    {
      "id": 1,
      "group_id": 1,
      "name": "标准套餐",
      "transfer_enable": 100,
      "reset_traffic_method": 1
    }
  ],
  "users": [],
  "servers": [],
  "routes": []
}
```

用户记录需要 id、email、受支持的 password、uuid 和十六进制 token；权益包括 plan_id、group_id、transfer_enable、u、d、expired_at、next_reset_at、speed_limit、device_limit 等。UUID 和订阅 token 原样保留，拒绝重复、无效引用与不安全数值。用户邮箱规范为小写。

套餐标签从 `tags` 数组或 JSON 数组字符串导入。套餐流量按 GiB 精确转成字节，节点倍率转成 rate_bps（10000 为一倍），不四舍五入。时间为 UTC Unix 秒，拒绝毫秒和日期字符串。源时区必须显式声明；首次计划重置时刻保留，后续日历使用 UTC，非 UTC 源会产生待审阅提示。重置枚举 0/1/2/3/4 映射为月初 / 按月 / 不重置 / 年初 / 按年，套餐 null 跟随导出系统默认。

旧信封中的 currency、units.money、units.plan_prices 可存在但不会导入。套餐 prices、旧 *_price、show、sell 和用户 balance、commission_balance、invite_user_id 等字段被明确排除，仅在报告的 excluded_fields 中计数，不保存其数值。导入不创建钱包流水或邀请关系；这些业务的完整历史应留在源数据库的备份中。

最大文件 25 MiB、主实体总数 50000。字段未知会生成不含原始值的 unmapped_field 提示，应用前需要审阅。bcrypt 与受限资源参数的 Argon2id 可直接验证；其他密码需要 `--allow-password-reset`，导入随机不可登录哈希，由管理员在用户管理中设置新密码后即可登录。

用户导入保留有效的 Telegram 绑定 ID，多个用户引用同一 Telegram ID 会报告冲突。

节点导入支持 VLESS、VMess、Trojan、Shadowsocks AEAD/SS2022 AES、Hysteria2、TUIC 5、AnyTLS（含 padding_scheme）、Naive、SOCKS5、HTTP/HTTPS；保留当前 Xboard 的 v2ray/hysteria 类型映射和受支持传输参数。Reality 校验私钥与公钥配对，TUIC 保留拥塞控制与 UDP 模式，HTTP TLS 保留独立 SNI。Mieru 及其 `mieru`、`traffic_pattern` 字段直接拒绝；`--allow-unmapped` 不能绕过该限制。固定认证覆盖、非空自定义 path/headers、UDP-over-TCP 或不支持的动态端口不能静默丢弃。Hy2 的上游范围 `port` 与显式顶层 `ports` 支持转换为公网跳跃集合，范围 `port` 取最小端口作为本地单端口，实际 `server_port` 独立保留；其它协议仍拒绝动态端口。范围冲突和非法间隔即使 `--allow-unmapped` 也失败，详见 [Hysteria 2 端口跳跃](hysteria2-hopping.md)。机器 token 与绑定不从源站导入。节点 `transfer_enable` 为字节上限（0/null/省略表示不限），`u`、`d` 为原始累计字节数；配额与当前计数同时保留。别名配额须与父节点一致，非零别名计数需先人工归并到父节点，不自动重复累加。

`network` 支持 tcp、ws、grpc、httpupgrade、h2 和 xhttp。VMess、VLESS、Trojan 可使用 XHTTP。H2 需要支持该传输的 Sing-box 节点内核，导入时保留 Host 数组。`network_settings` 的 path、host、serviceName 和 mode 映射到对应传输字段。WebSocket 的 `?ed=2048`（包括编码键）或 `maxEarlyData` / `max_early_data` 转成 0–4096 的 `max_early_data`，启用时只接受 Sec-WebSocket-Protocol。原路径中的其它查询参数和编码保持原样；含查询参数的 WS 不下发到 Sing-box，含查询参数的 XHTTP 不下发到 Mihomo。HTTPUpgrade 的不同节点端和客户端对查询参数解释不一致，因此拒绝含 `?` 或 `%` 的路径。两处 Early Data 值不一致、大小越界、不同 Host 来源冲突或顶层非 Host 自定义请求头都会拒绝。XHTTP `network_settings.extra` 支持对象或 JSON 字符串，严格映射到 `transport.extra`；受支持的请求头应放在 `extra.headers`。填充/POST 范围与 XMUX 的整数输入会规范为字符串，独立下载的地址、端口、TLS 与路径必须明确。未知字段、递归下载、服务端私钥、非法范围和冲突选项即使指定 `--allow-unmapped` 也会失败，避免丢掉影响连接的配置；完整字段见 [XHTTP 高级配置](xhttp-advanced.md)。具体支持矩阵见 [传输兼容](transports.md)。

## 节点运营配置

可选顶层 `server_push_interval` / `server_pull_interval` 是整数秒，省略均为 120。上报范围 30–120、拉取范围 30–3600，随业务实体在同一原子导入中保存；无效值记入 `report.json` 的 `invalid_node_interval`，不生成 SQL，不能用 `--allow-unmapped` 绕过。范围与在线时效的关系见 [节点同步间隔](node-intervals.md)。

可选顶层 `routes` 导出 `v2_server_route` 的 `{id,remarks,match,action,action_value,created_at?,updated_at?}`，节点 `route_ids` 保持给定顺序；先导入规则再导入节点，缺失规则、未知动作和无效目标拒绝生成 SQL。

`parent_id` 允许单层线路别名，导出顺序不限，导入按父节点在前排序。父子必须具有一致的协议参数、服务端端口、权限组、路由和倍率，每父最多 100 个别名；客户端地址/端口、名称、标签和显示仍独立。循环、多层、缺失父节点或不一致配置会明确拒绝，不自动覆盖子节点配置。SS2022 子节点应显式提供与父节点一致的 server_key，避免从不同创建时间推导错误密钥。

上游 `rate_time_ranges` 每项 `{start,end,rate}` 采用 H:i，包含结束分钟且重叠时先出现的规则优先。转换器展开最多 1440 个分钟位置后合并为本项目的半开 UTC 区间。例如源 `08:00–09:00` 转为 `[08:00,09:01)`，`23:59–23:59` 转为 `[23:59,24:00)`，保留倍率和优先级。源区间不得跨午夜；规范化结果最多 24 段，超过需要人工整理。只有 source_timezone 为 UTC 才能直接导入时段；本地时区、夏令时需要操作者先显式转换和审阅，不能仅改时区标签。

## 预检与应用

```sh
bun run import:xboard --input /secure/export.json --out /secure/import-review
# 审阅 report.json、受保护的 import.sql，确认保留源备份
bun run setup:local --persist-to /tmp/xboard-import-check
bun run import:xboard --input /secure/export.json --out /secure/import-apply \
  --apply --local --persist-to /tmp/xboard-import-check
```

输出目录不能已存在，目录权限 0700，SQL / 报告权限 0600。报告包含输入 SHA-256、实体数量、排除字段、源单位与问题，不包含密码和 token 值。SQL 含敏感凭据，应离线保存。应用时有未处理提示会拒绝打开数据库；明确接受时才使用 `--allow-unmapped`。

空库守卫与全部插入在一个 D1 batch 中执行；任何引用、约束或非空检查失败都会回滚。不能逐句执行。导入后检查外键、实体数、原有效期、流量和订阅凭据，再创建管理员。

## 全新目标数据库

本项目尚未发布，不维护旧开发版本的数据库升级链。当前基线由 [0001_schema.sql](../packages/database/migrations/0001_schema.sql) 定义，不建立订单、钱包、邀请、工单、附件或可编辑邮件模板，也没有旧表冻结触发器。导入目标必须完整应用当前基线，并且所有业务表为空；`v2_settings`、`revisions` 和任务扫描/租约元数据可有初始值。

已有早期本地开发目录不自动清空，也不适用于此基线。保留原目录，另用 `--persist-to` 指向新的目录验证；不要把源 Xboard 库或旧开发库当作导入目标。源站完整备份仍应保留，被排除的商业或工单记录只留在源备份，不写入本产品。

`tests/import.mjs` 验证真实 D1 导入、单位/协议/密码预检、文件权限、非空库拒绝和失败原子性；失败不能修改目标已有账户、权益、会话或审计。`tests/noncommercial.mjs` 检查全新基线没有排除业务结构，并验证现行业务正常运作；真实备份恢复见 [数据库说明](database.md)。

## ECH 与 VLESS 新加密

导入映射上游 `tls_settings.ech`（AnyTLS 为 `tls.ech`）的 enabled/config/query_server_name/key，私钥单独保存为 `ech_private_key`。静态 ECHConfigList 可输入 PEM 或标准 Base64；Rust 规范化为 PEM 并验证 ECH KEYS 中的 X25519 公私钥与配置逐项匹配。仅支持 VMess/VLESS/Trojan/AnyTLS 的验证证书 TLS。文件路径不能复制到 Workers，非空 key_path/config_path 会直接拒绝，即使指定 `--allow-unmapped`。DNS 模式不在导入期间访问域名，运行时还需要对应订阅模板提供解析器。

VLESS `encryption` 对象保留 enabled/encryption/decryption。导入支持 `mlkem768x25519plus` 的 1–8 对有序 X25519、ML-KEM-768 或混合认证密钥和两端独立设置的填充。Rust 校验外观、票据范围和每个位置的公私钥，任一错配都会中止整次导入。关闭加密时残留的参数会报告 `inactive_setting`。导入前执行 `bun run build` 生成共享 WASM。[高级 TLS 与加密](advanced-tls.md)

## 自定义节点配置

支持节点顶层 `kernel_type`、`custom_outbounds`、`custom_routes`、`cert_config` 转换为内部 `protocol_settings.node`。原生出站或路由必须声明 `singbox` / `xray`，不自动猜测内核。证书须使用明确的 `cert_mode` 与对应字段；未知字段、悬空引用、循环链路及不支持的路由即使 `--allow-unmapped` 也拒绝。非空 `custom_route_rules` 与 `kernel_log_level` 需先在源导出中显式处理，不静默丢弃。出站凭据、DNS Token 和证书私钥只保存于受保护的 SQL，报告与输出不回显。父子线路须使用一致的节点配置；完整合同与真实节点运行边界见 [节点高级配置](node-custom-config.md)。
