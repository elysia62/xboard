# 订阅模板与分流规则

管理端「系统配置 → 订阅模板」打开六个独立的客户端编辑器。Sing-box 使用 JSON，Clash、Clash Meta 和 Stash 使用 YAML，Surge 和 Surfboard 使用 INI。默认选中 Sing-box。输入停止 1.5 秒后自动校验并保存，切换客户端时原页签仍会保存。再次打开时可以继续编辑原有注释、缩进与规则顺序。清空并等待保存可恢复该客户端的默认配置。

用户从首页「一键订阅」获取链接。Worker 根据显式 `flag` 或客户端标识选择对应模板。Mihomo 使用 Clash Meta。保存成功后新订阅使用新版本。验证错误会显示在编辑器下方，上一次成功保存的配置可继续下发。若另一位管理员已修改模板，界面会保留当前输入并提示重新载入。

## 模板如何插入节点

`$nodes` 必须作为策略组选项的完整字符串，不能放在 URL 或其他字段中充当变量。生成器先进行用户权限、订阅线路过滤和协议能力筛选，再将兼容节点插入 `$nodes`。YAML 原文可保留空的 `proxies: []`，策略组可留空以自动插入节点。Sing-box 的空 selector/urltest 组也会插入节点。Surge 和 Surfboard 支持在 `[Proxy]` 单独一行填写 `$proxies`，在 `[Proxy Group]` 使用 `$proxy_group`。模板不能定义静态代理或静态协议 outbound，因此不能覆盖真实节点、用户 UUID、SS2022 密钥或 TLS 参数。节点标签仍使用 `线路名称 (编号)`，模板组名不能包含括号，避免与动态节点冲突。

- 每份模板必须有 `PROXY` 组，且经组引用能到达 `$nodes`。
- Clash、Clash Meta、Stash 的最终规则必须是 `MATCH,PROXY`，Surge 和 Surfboard 为 `FINAL,PROXY`；Sing-box 的 `route.final` 必须是 `PROXY`，且显式保留 `direct` outbound。
- 组引用必须存在，禁止重复选项、循环引用和悬空规则目标。
- `xboard-filter: { "include": […], "exclude": […] }` 对授权且兼容节点的名称和标签做大小写不敏感的子串匹配。它只影响所在组，不扩大用户线路权限。
- 如果分组展开后无任何选项，可以通过 `xboard-fallback` 显式引用其它组或 `DIRECT` / `direct`。未配置回退时返回 422，不自动改为直连、不删除该组。回退只有在该组所有展开选项都为空时使用。
- `xboard-filter` 和 `xboard-fallback` 是本项目的模板扩展；在输出中删除，客户端只收到原生字段。
- 如果订阅本身没有任何匹配且兼容的节点，仍返回 422，不生成纯直连配置。客户端不支持的协议继续跳过并报告数量，不伪装为其它协议。

## Clash / Mihomo 示例

编辑器保留源 YAML。Rust 另外生成规范化 JSON 供订阅组装。下发的 JSON 属于 YAML 1.2 子集，客户端按 YAML 读取。对象成员顺序会保留，避免改变 `nameserver-policy` 的匹配优先级。策略组、规则和节点列表的顺序同样保留。

```json
{
  "proxy-groups": [
    { "name": "PROXY", "type": "select", "proxies": ["Premium", "$nodes"] },
    {
      "name": "Premium",
      "type": "select",
      "proxies": ["$nodes"],
      "xboard-filter": { "include": ["premium"] },
      "xboard-fallback": ["DIRECT"]
    }
  ],
  "rule-providers": {
    "local": {
      "type": "inline",
      "behavior": "domain",
      "payload": ["+.example.test"]
    }
  },
  "rules": ["RULE-SET,local,DIRECT", "MATCH,PROXY"]
}
```

支持原生 `select`、`url-test`、`fallback` 和 `load-balance`。后三种健康检查组必须明确填写 HTTPS `url`；`interval` 为 60–86400 秒，支持 `lazy`；只有 `url-test` 接受 0–5000 的 `tolerance`。`load-balance.strategy` 为 `consistent-hashing`、`round-robin` 或 `sticky-sessions`，其它组不能携带该字段。组可配置 `hidden`。顶层可设置本地 `mixed-port`、`ipv6`、`log-level`；只允许 `allow-lan:false`、回环 `bind-address` 和 `mode:rule`。未指定时使用 `127.0.0.1:7890`。

规则类型：`DOMAIN`、`DOMAIN-SUFFIX`、`DOMAIN-KEYWORD`、`IP-CIDR`、`IP-CIDR6`、`SRC-IP-CIDR`、`DST-PORT`、`SRC-PORT`、`PROCESS-NAME`、`NETWORK`、`RULE-SET`、最终 `MATCH`。端口为单个 1–65535 整数；IP 条件验证地址/CIDR。IP/规则集可使用 `no-resolve`。不接受正则、脚本、GEOIP/GEOSITE 数据库、远程代理提供器或控制器配置。

`rule-providers` 支持 `inline` 和 `http`，行为为 `domain`、`ipcidr`、`classical`。HTTP 提供器使用 HTTPS，可配置 `format:yaml|text|mrs`（MRS 不支持 classical）、`interval`、`proxy`、`size-limit`；可选缓存路径必须位于 `./rules/` 且不得与其它提供器重复。inline 使用 YAML payload 数组，不含 URL 或下载参数。服务器仅保存和渲染定义，下载由客户端自行执行。不要把仅供服务器使用的密钥放入规则 URL：这些 URL 会出现在用户订阅中。

原生字段依据：[策略组](https://wiki.metacubex.one/config/proxy-groups/)、[规则提供器](https://wiki.metacubex.one/config/rule-providers/)。本实现是这些配置的明确子集；不在允许列表中的字段返回错误。

## Sing-box 示例

```json
{
  "outbounds": [
    { "type": "selector", "tag": "PROXY", "outbounds": ["$nodes", "direct"] },
    { "type": "direct", "tag": "direct" }
  ],
  "route": {
    "rule_set": [
      {
        "type": "inline",
        "tag": "local",
        "rules": [{ "domain_suffix": ["example.test"] }]
      }
    ],
    "rules": [
      { "rule_set": ["local"], "action": "route", "outbound": "direct" }
    ],
    "final": "PROXY"
  }
}
```

支持 `selector`、`urltest`、唯一 `direct`。selector 的 `default` 必须引用展开后实际存在的显式选项，不能是 `$nodes`；不允许引用动态节点名称。URL-test 的 `url` 必须为 HTTPS；`interval` / `idle_timeout` 为正整数加 `s`、`m` 或 `h`，支持 `tolerance` / `interrupt_exist_connections`。

路由支持 `route` 和 `reject` action；条件支持 `domain`、`domain_suffix`、`domain_keyword`、`ip_cidr`、`source_ip_cidr`、`port`、`source_port`、`network`、`process_name`、`rule_set`、`ip_is_private`、`source_ip_is_private`、`invert`，以及 `type:logical` 的 `and` / `or`。字符串条件使用数组，network 使用 `tcp` / `udp` 字符串；port/source_port 使用整数数组。逻辑子条件和 inline rule-set 内部不允许嵌套引用其它 rule-set，也不能携带 action/outbound。

`route.rule_set` 可使用 inline 条件数组，或 remote 的 HTTPS `url`、`format:source|binary`、`download_detour` 和 `update_interval`。不支持本地文件加载。可选 inbounds 允许本机回环的 `mixed` / `socks` / `http`，以及下文的单个 TUN 入站；禁止认证参数和公网代理监听。不指定 inbounds 时默认 `127.0.0.1:7890`。支持有限的 log 字段、`route.auto_detect_interface` 与 `route.default_domain_resolver`；实验接口、任意协议 outbound 不在模板范围。

依据：[selector](https://sing-box.sagernet.org/configuration/outbound/selector/)、[urltest](https://sing-box.sagernet.org/configuration/outbound/urltest/)、[路由规则](https://sing-box.sagernet.org/configuration/route/rule/)、[规则集](https://sing-box.sagernet.org/configuration/rule-set/)。面向已验证的现代原生字段，不做旧客户端配置降级。

## Surge、Surfboard INI 与 Stash YAML

Surge 示例可直接粘贴到后台 INI 编辑器。保存时保留 INI 原文，并将 `general`、`proxy-groups`、`rules` 转为下发所需的结构。Surfboard 使用独立模板，保留本客户端的节点编码，默认日志级别为 `notify`。通过 API 创建的 JSON 配置也可在编辑器中继续使用。

```ini
[General]
dns-server = 1.1.1.1, system
encrypted-dns-server = https://1.1.1.1/dns-query
proxy-test-url = https://www.gstatic.com/generate_204
internet-test-url = https://www.gstatic.com/generate_204

[Proxy Group]
PROXY = select, Auto, $nodes, DIRECT
Auto = url-test, $nodes, interval=600, tolerance=50

[Rule]
DOMAIN-SUFFIX,example.test,DIRECT
FINAL,PROXY
```

Surge 支持 select/url-test/fallback；测试参数 interval 为 60–86400 秒、timeout 为 1–60、tolerance 为 0–5000（仅 url-test），测试组可设 evaluate-before-use/no-alert，全部组可设 hidden。测试组要求 General 中明确提供两个 HTTPS 测速地址。General 另支持 ipv6、test-timeout、DNS 和 encrypted-dns-follow-outbound-mode。规则支持 DOMAIN、DOMAIN-SUFFIX、IP-CIDR/IP-CIDR6、HTTPS RULE-SET 和最终 FINAL；IP/规则集支持 no-resolve。旧组 url 与 loglevel 已不再是有效配置项，本项目明确拒绝。依据：[Surge 组参数](https://manual.nssurge.com/policy-groups/parameters.html)、[General](https://manual.nssurge.com/profile/general.html)。

INI 只接受 General、Proxy Group、Rule，以及空 Proxy 段或单一 DIRECT=direct。拒绝重复段、重复键、未知字段、带引号/转义的值、脚本、MITM、托管配置/include/条件指令和内嵌代理。支持整行及空白引导的注释、CRLF 和 Unicode 名称；URL 的 `https://` 不会被当作注释。生成节点名称会净化 INI 分隔符、引号、反斜杠和 `//`；纯分隔符名称使用 `Node (编号)`。

Stash 示例：

```yaml
mode: rule
dns:
  nameserver: ["https://1.1.1.1/dns-query"]
  default-nameserver: [system]
  proxy-server-nameserver: [1.1.1.1]
  follow-rule: false
proxy-groups:
  - name: PROXY
    type: select
    proxies: [Auto, "$nodes", DIRECT]
  - name: Auto
    type: url-test
    proxies: ["$nodes"]
    interval: 600
    tolerance: 50
rules:
  - DOMAIN-SUFFIX,example.test,DIRECT
  - MATCH,PROXY
```

Stash 支持 select/url-test/fallback/load-balance；interval 为 60–86400 秒、lazy/hidden 为布尔、tolerance 仅 url-test，负载策略仅 consistent-hashing/round-robin。不会注入 Mihomo 的本地监听或 TUN 字段。Stash 测速按代理自身 benchmark 设置执行，组级 `url` 不适用，本项目拒绝该字段。规则支持上述 Clash 子集，但源地址使用原生 `SRC-IP`，不接受仅桌面有效的 PROCESS-NAME。依据：[Stash 策略组](https://stash.wiki/en/proxy-protocols/proxy-groups)、[测速](https://stash.wiki/en/proxy-protocols/proxy-benchmark)、[规则](https://stash.wiki/en/rules/rule-types)。

Stash 远程规则提供器使用原生 behavior/url，可选 format:yaml|text、interval、唯一 `./rules/` 路径，不接受 Mihomo 的 type:http/MRS/proxy/size-limit；inline 仅 type:inline、behavior、payload。DNS 支持 nameserver/default-nameserver/proxy-server-nameserver、域名 nameserver-policy、ipv6、follow-rule 与 skip-cert-verify:false。解析地址允许 system、IP、UDP/TCP/TLS/HTTPS，bootstrap 子集仅 system/IP；开启 follow-rule 要求独立 proxy-server-nameserver。暂不接受 fake-IP/fallback/QUIC/DHCP、规则集 DNS 策略及其他未列出的字段。原生 inline 和独立代理 DNS 需 Stash iOS/tvOS 3.6+ 或 macOS 4.3+，SRC-IP/SRC-PORT 需 5.0+。依据：[规则集](https://stash.wiki/en/rules/rule-set)、[DNS](https://stash.wiki/en/features/dns-server)。

两种模板均限制为 64 KiB，保留顺序，沿用组循环/目标引用、权限和能力过滤、空组明确回退、版本冲突、单格式启用及缓存失效。没有远程规则抓取或任意字段透传。实际 Surge/Stash 终端验收仍待完成，WASM/API 测试不等于客户端实际联网测试。

## 原生 YAML 与解析边界

使用维护中的纯 Rust [saphyr-parser 0.4.1](https://docs.rs/saphyr-parser/0.4.1/saphyr_parser/) 的事件解析器。核心逐个处理事件，不构造可执行对象、不解析自定义类型、不展开锚点。YAML 和 JSON 文本输入都拒绝重复映射键；另拒绝全部 tag（包括 `!!str`）、锚点、别名、合并键、复杂映射键、多文档、控制字符以及原型相关键。JSON 模式首先验证 JSON 语法，不把 YAML 当成 JSON 接收。

YAML 只接受字符串键。标量支持普通字符串、引号字符串、JSON 数字、true/false 与 null 的 YAML 常用大小写；不推断日期，`yes` / `on` 保持字符串，整数 `001` 也不会被解释成八进制。布尔和数值字段仍由配置校验要求正确类型。格式错误报告行列位置，不回显整段源文本。

每份源文本与规范化后的 JSON 都限 64 KiB UTF-8；解析过程中立即检查深度 12、最多 12000 个解析节点（包含映射键）、每对象最多 100 个字段、每数组最多 2000 项、单个字符串最多 4096 字节。不会等到巨大嵌套或别名图展开后才检查。既有 `{content:对象}` API 仍支持；需要保留文本重复键检查时使用 `{syntax,source}`。

## DNS 和 TUN 配置

这些是显式验证的原生字段子集，未列入的字段会报错。服务器和预览只生成配置，不监听 DNS、不创建设备、不请求远程规则地址。使用者在本机导入配置后，客户端才按设置访问 DNS 或规则 URL。默认模板没有 DNS/TUN，不会自动开启 TUN。TUN 的可运行性仍取决于客户端版本、平台与设备权限，配置检查不等于实际创建网卡测试。

Clash 可以直接填写以下 YAML；后台提供对应 DNS/TUN 示例按钮。示例 TUN 显式关闭，启用前按客户端平台调整。

```yaml
dns:
  enable: true
  listen: 127.0.0.1:1053
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-filter: ["*.lan"]
  default-nameserver: [1.1.1.1]
  nameserver: ["https://1.1.1.1/dns-query"]
tun:
  enable: false
  stack: system
  auto-route: true
  auto-detect-interface: true
  dns-hijack: ["any:53"]
  mtu: 1500
proxy-groups:
  - name: PROXY
    type: select
    proxies: [Balanced, "$nodes"]
  - name: Balanced
    type: load-balance
    proxies: ["$nodes"]
    strategy: consistent-hashing
    url: https://example.test/check
    interval: 300
rules:
  - MATCH,PROXY
```

Clash DNS 允许：

- 严格布尔 `enable`、`ipv6`、`use-hosts`、`use-system-hosts`、`respect-rules`、`prefer-h3`；`listen` 仅回环 IP 加非零端口；开启 DNS 必须有 nameserver。
- `enhanced-mode:fake-ip|redir-host`、`cache-algorithm:lru|arc`；`fake-ip-range` 必须是 `198.18.0.0/15` 内的 IPv4 前缀。`fake-ip-filter` 只接受域名及 `*. / +. / .` 前缀，`fake-ip-filter-mode` 限 blacklist/whitelist；这些字段要求 fake-ip 模式。
- `nameserver`、`proxy-server-nameserver`、`direct-nameserver`、`fallback` 各最多 16 个 IP 或 UDP/TCP/TLS/HTTPS 地址。`default-nameserver` 在本子集中只接受 IP 字面量。地址禁止 URL 用户名/密码和 `#` 参数；不支持 system/DHCP、QUIC 或任意接口选择扩展。
- `nameserver-policy` 的键可为上述域名模式或 `rule-set:名称`，值可为单地址或地址列表。规则集必须存在，行为只能 domain/classical，不能引用 ipcidr；classical 只按客户端的域名规则匹配。
- `respect-rules:true` 必须提供 `proxy-server-nameserver`，避免代理服务器域名解析递归。配置 fallback 必须同时显式提供 `fallback-filter.geoip:false`；过滤器另允许 IP CIDR 和域名列表，不隐式依赖 GEOIP 数据文件下载。

Clash TUN 必须显式给出 boolean `enable`。允许 `stack:system|gvisor|mixed`、`device`、`mtu`（1280–9000）、`udp-timeout`（1–600 秒）、`auto-route` / `auto-redirect` / `auto-detect-interface` / `strict-route`、显式 CIDR 的 `route-address` / `route-exclude-address`。自动路由要求自动检测出口；auto-redirect 要求 auto-route。`dns-hijack` 最多 8 项，只允许 `any:53` 或 IP:53，可带 tcp/udp 前缀，并要求已开启 DNS。

Sing-box 使用现代 typed DNS server：`udp`、`tcp`、`tls`、`https`、`local`、`fakeip`，最多 16 个且 tag 唯一。网络 DNS 支持 server、server_port、detour、domain_resolver；TLS 可设 enabled:true 和 server_name，HTTPS 可设 path。禁止 insecure、证书文件、凭据和额外任意拨号字段。DNS 主机名必须有显式 domain_resolver；所有 resolver 和 detour 引用必须存在，resolver 链不能循环或指向 fakeip。Fake IP 地址限制在 IPv4 `198.18.0.0/15` 或 IPv6 `fc00::/7` 内，必须通过 DNS 规则使用，不能成为最终默认解析器。

Sing-box DNS 顶层可设 final、strategy、disable_cache、disable_expire、cache_capacity（1024–1000000）、reverse_mapping。最多 200 条 DNS 规则，条件为 domain/domain_suffix/domain_keyword/rule_set/query_type/invert；完整域名与普通后缀不接受 Clash 通配写法，domain_suffix 可有前导点。query_type 限 A/AAAA/HTTPS/SVCB/TXT/MX/PTR/SRV，action 为 route（明确 server，可带 disable_cache/rewrite_ttl）或 reject。所有规则集必须在 route.rule_set 中定义。存在 fakeip 或经代理发送的 DNS 时，必须明确 `route.default_domain_resolver`；该解析器及它的完整 bootstrap 链都必须解析真实地址且直连，避免代理主机名依赖自身代理才能解析。

Sing-box TUN 最多一个入站，使用 type: tun、唯一 tag、1–2 个显式 address（最多每个 IP 族一个）、interface_name、mtu、stack、auto_route、auto_redirect、strict_route、route_address、route_exclude_address 与 `dns_mode:disabled|native|hijack`。自动路由要求 route.auto_detect_interface:true；自动重定向要求 auto_route；DNS 接管要求 dns 配置。Sing-box TUN 入站没有 Clash 的 enable:false：加入入站本身就会在客户端启动时创建设备。后台示例明确使用 auto_route:false/dns_mode:disabled，不自动改系统路由；不需要 TUN 时删除该入站。

依据：[Mihomo DNS](https://wiki.metacubex.one/en/config/dns/)、[Mihomo TUN](https://wiki.metacubex.one/en/config/inbound/tun/)、[fallback](https://wiki.metacubex.one/en/config/proxy-groups/fallback/)、[load-balance](https://wiki.metacubex.one/en/config/proxy-groups/load-balance/)、[Sing-box DNS](https://sing-box.sagernet.org/configuration/dns/)、[DNS 规则](https://sing-box.sagernet.org/configuration/dns/rule/)、[TUN](https://sing-box.sagernet.org/configuration/inbound/tun/)。已用 Mihomo 1.19.34 和 Sing-box 1.14.6 运行实际生成文件的配置检查；不宣称较旧客户端兼容这些新字段。

## API、数据库与缓存

管理员前缀 `/api/v2/admin`，统一 `{data: …}` 信封；均使用现有管理员鉴权与来源检查。

| 接口                                   | 请求 / 返回                                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /subscribe/template/editor`       | 六个客户端的 `{format,source,id,revision}`。首次打开返回默认源文本，ID 和版本为空                              |
| `POST /subscribe/template/editor`      | 提交上述四个字段，校验成功后正文直接生效。版本冲突返回 409，格式校验失败返回 422                               |
| `GET /subscribe/template/fetch?page=1` | 模板数组，每页 50 条；可用 `?id=` 读取单份                                                                     |
| `POST /subscribe/template/validate`    | `{name,format,content}` 或文本 `{name,format,syntax,source}`；成功 `{valid:true,content:规范JSON对象}`，不写库 |
| `POST /subscribe/template/save`        | 与 validate 相同的两种输入；修改增加 `{id,revision}`；返回完整模板                                             |
| `POST /subscribe/template/activate`    | `{id,revision,enabled}`；返回完整模板                                                                          |
| `POST /subscribe/template/drop`        | `{id,revision}`；返回 `true`                                                                                   |
| `GET /api/v1/user/subscribe/templates` | 登录用户可读 `{revision,templates:[{id,name,format,content,revision}]}`，只含当前启用版本                      |

`format` 支持 `sing_box`、`clash`、`clashmeta`、`stash`、`surge` 和 `surfboard`。`content` 是 JSON 对象；`syntax` 为 json/yaml/ini，`source` 为文本；clash、clashmeta 和 stash 使用 YAML，surge 和 surfboard 使用 INI。两种请求形式不能混用，未知字段拒绝。数据库保存规范化 `content`，文本输入另存 `source` 和 `syntax`，管理端编辑器读取原文。创建后格式不可变，更换格式请新建。并发修改同一版本只有一个成功，其余 409；过期的启用请求不会先停用别人的模板。不同模板的有效启用请求按数据库事务顺序执行，最终同格式始终最多一份启用。配置审计只记录操作、格式、模板编号/名称和 revision，不保存完整模板。

首次安装基线包含上游同名表 `v2_subscribe_templates`，记录 format、source、syntax、enabled、revision 和时间；同格式模板名称唯一，启用状态通过部分唯一索引约束。没有默认业务记录，仅初始化 revisions 元数据。最大 100 份模板；源文本及规范化 UTF-8 JSON 各最多 64 KiB，解析限制见前文，组数 32、规则提供器/规则集各 32、路由规则 1000，组选择 64、分组 include/exclude 各 20 项且每项 100 字节。细分字段有更严格上限，均由 Rust 验证。

每次订阅读取当前用户权限、节点 revision、模板全局 revision 和协议前缀设置后，才查 `subscription:v16` KV 缓存。启用「在订阅中展示订阅信息」时按请求计算剩余流量、下次重置天数和套餐到期日，复用权限组节点缓存。关键词与协议筛选会显示过滤掉的线路数。SIP008 固定为每条实际线路一个 UUID，使用量由 `bytes_used` 和 `bytes_remaining` 表示。模板新增、编辑、启停、删除均通过 D1 trigger 递增全局 revision。旧 KV 内容自然过期，新的请求不再命中旧版本；权限禁用、令牌轮换仍立即验证 D1。模板内容仅在未命中订阅缓存时读 D1；服务端没有任意 URL 获取行为。`X-Subscription-Template-Revision` 可用于诊断版本，ETag 仍按实际输出内容生成。

一次请求读取权限与后续内容之间仍可能发生管理员修改，已开始的请求允许完成；下一次读取新 revision 的请求会使用新版本。缓存不用于代替鉴权。复杂模板与较多节点增加 WASM CPU 和结果大小，应根据实测使用合适 Workers 计划，不能保证免费计划 10ms 内完成。

## 上游兼容边界与验证

固定版 Xboard 初次安装从规则文件初始化六份模板。此处编辑器的默认值对应实际 Worker 生成器。Clash 系列使用回环监听和单个 `PROXY` 组，Sing-box 使用当前验证的入站和路由格式，Surge 和 Surfboard 使用各自的节点编码。固定版示例包含 LAN 或控制器监听、旧版 Sing-box DNS、托管配置 URL、分地区规则和更广的原生指令。编辑器仅校验本文列明的客户端字段。[上游模板初始化](https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/database/migrations/2025_07_27_000001_create_v2_subscribe_templates_table.php) [上游默认规则](https://github.com/cedar2025/Xboard/tree/d826a3b32f73bde24acce2a3ab033c6538ce121d/resources/rules)

本地验证（先生成 WASM 与 Worker 产物）：

```sh
cargo test --workspace
cargo clippy --workspace --all-targets --all-features -- -D warnings
node tests/templates.mjs
node tests/template-native.mjs
node tests/apple-templates.mjs
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo node tests/templates.mjs --clients --browser
SING_BOX_BIN=/path/to/sing-box MIHOMO_BIN=/path/to/mihomo node tests/template-native.mjs --clients --browser
```

模板测试使用独立 workerd、临时 D1 与 KV，覆盖输入校验、并发修改、缓存失效、授权节点和令牌撤销。安装客户端二进制后可检查生成的 Mihomo、Sing-box 配置。桌面和手机浏览器测试会在六个 Monaco 编辑器中粘贴原生配置、切换页签、重新打开并清空恢复，随后以用户订阅链接核对下发内容。截图保存在 `build/ui-alignment/`。

```sh
bun run test:admin-template-browser
```
