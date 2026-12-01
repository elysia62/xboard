import "./ResponsiveTable.css";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ADMIN } from "@xboard/api-client";
import type {
  NodeTelemetry,
  NodeOnlineConnections,
  TelemetryNode,
  TelemetryNodeList,
  TelemetryTimestamp,
  TelemetryResource,
} from "../../../../packages/api-client/src/node-telemetry";
import {
  Alert,
  Badge,
  Button,
  Empty,
  Icon,
  Input,
  PageHeader,
  Panel,
  QueryState,
  Stat,
  bytes,
  dateUtc,
  useQuery,
} from "@xboard/ui";
import "./NodeTelemetry.css";

const base = ADMIN + "/server/manage/telemetry";
const heartbeatNames: Record<TelemetryNode["heartbeat_state"], string> = {
  never: "尚未上报",
  online: "在线",
  stale: "心跳过期",
  disabled: "已停用",
  invalid: "心跳时间异常",
};
const freshnessNames: Record<TelemetryTimestamp["state"], string> = {
  missing: "尚未上报",
  unknown: "采样时间未知",
  fresh: "近期快照",
  stale: "快照已过期",
  invalid: "快照异常",
};
const warningNames: Record<string, string> = {
  invalid_resource: "部分资源指标格式异常",
  resource_exceeds_total: "上报的资源用量超过总量，请检查节点统计",
  invalid_cpu: "CPU 使用率超出有效范围",
  invalid_metric: "部分节点指标数值无效",
  invalid_cpu_cores: "逐核心 CPU 指标无效",
};
const recorded = (value: number | null) =>
  value === null
    ? "尚无记录"
    : !Number.isSafeInteger(value) || value < 0 || value > 253402300799
      ? "时间数据异常"
      : dateUtc(value);
const value = (number: number | null | undefined) =>
  number === null || number === undefined
    ? "未提供"
    : number.toLocaleString("zh-CN");
const uptime = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined
    ? "未提供"
    : `${Math.floor(seconds / 86400)} 天 ${Math.floor((seconds % 86400) / 3600)} 时 ${Math.floor((seconds % 3600) / 60)} 分`;
const freshness = (
  snapshot: TelemetryTimestamp,
  now: number,
): TelemetryTimestamp["state"] =>
  snapshot.state === "fresh" &&
  snapshot.expires_at !== null &&
  snapshot.expires_at <= now
    ? "stale"
    : snapshot.state;
function SnapshotLabel({
  snapshot,
  time,
}: {
  snapshot: TelemetryTimestamp;
  time: number;
}) {
  const state = freshness(snapshot, time);
  return (
    <div className="telemetry-stamp">
      <Badge
        tone={
          state === "fresh"
            ? "green"
            : state === "invalid"
              ? "red"
              : state === "missing"
                ? "neutral"
                : "amber"
        }
      >
        {freshnessNames[state]}
      </Badge>
      <span>{recorded(snapshot.updated_at)}</span>
      {snapshot.expires_at !== null && (
        <span>有效至 {recorded(snapshot.expires_at)}</span>
      )}
    </div>
  );
}
function Resource({
  label,
  item,
}: {
  label: string;
  item: TelemetryResource | null | undefined;
}) {
  return (
    <div className="telemetry-resource">
      <div className="row-between">
        <strong>{label}</strong>
        <span>
          {item?.percent === null || item?.percent === undefined
            ? "未提供容量"
            : `${item.percent.toFixed(1)}%`}
        </span>
      </div>
      <meter
        aria-label={`${label}使用率`}
        min={0}
        max={100}
        value={Math.min(100, item?.percent ?? 0)}
      />
      <p>{item ? `${bytes(item.used)} / ${bytes(item.total)}` : "尚未上报"}</p>
    </div>
  );
}
function Pagination({
  page,
  more,
  loading,
  onChange,
}: {
  page: number;
  more: boolean;
  loading: boolean;
  onChange: (page: number) => void;
}) {
  return (
    <div className="pager">
      <span>第 {page} 页</span>
      <Button
        variant="ghost"
        disabled={loading || page === 1}
        onClick={() => onChange(page - 1)}
      >
        上一页
      </Button>
      <Button
        variant="ghost"
        disabled={loading || !more}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </Button>
    </div>
  );
}
function NodeDetails({ id, onBack }: { id: number; onBack: () => void }) {
  const detail = useQuery<NodeTelemetry>(base + "?node_id=" + id);
  const [page, setPage] = useState(1),
    [automatic, setAutomatic] = useState(false),
    [clock, setClock] = useState(Date.now());
  const online = useQuery<NodeOnlineConnections>(
    base + `/online?node_id=${id}&page=${page}`,
  );
  const received = useRef({ data: detail.data, at: Date.now() });
  if (received.current.data !== detail.data)
    received.current = { data: detail.data, at: Date.now() };
  const currentTime =
    (detail.data?.server_time ?? Date.now() / 1000) +
    Math.max(0, clock - received.current.at) / 1000;
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!automatic) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        detail.reload();
        online.reload();
      }
    }, 30000);
    return () => clearInterval(timer);
  }, [automatic, detail.reload, online.reload]);
  const refresh = () => {
    detail.reload();
    online.reload();
  };
  const data = detail.data,
    status = data?.status.data,
    metrics = data?.metrics.data;
  const live =
    !!data?.node.enabled &&
    data.node.last_seen_at !== null &&
    data.node.last_seen_at > currentTime - (data?.freshness_seconds ?? 180) &&
    data.node.last_seen_at <= currentTime;
  const summaryFresh =
    live && !!data && data.connections.expires_at > currentTime;
  const rows =
    online.data?.items.filter(
      (item) => item.expires_at > currentTime && live,
    ) ?? [];
  return (
    <div className="telemetry-details">
      <div className="telemetry-toolbar">
        <Button variant="secondary" onClick={onBack}>
          <Icon name="arrow" size={16} />
          返回节点列表
        </Button>
        <div className="row-wrap">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={automatic}
              onChange={(event) => setAutomatic(event.target.checked)}
            />
            每 30 秒刷新
          </label>
          <Button
            variant="secondary"
            disabled={detail.loading || online.loading}
            onClick={refresh}
          >
            <Icon name="refresh" size={16} />
            刷新监控
          </Button>
        </div>
      </div>
      <QueryState
        loading={detail.loading && !data}
        error={detail.error}
        retry={detail.reload}
      >
        {data && (
          <>
            <Panel
              title={data.node.name}
              description={`${data.node.type.toUpperCase()} · ${data.node.host}:${data.node.port}`}
              action={
                <Badge
                  tone={
                    live
                      ? "green"
                      : data.node.heartbeat_state === "invalid"
                        ? "red"
                        : "neutral"
                  }
                >
                  {live
                    ? "在线"
                    : data.node.heartbeat_state === "online"
                      ? "心跳过期"
                      : heartbeatNames[data.node.heartbeat_state]}
                </Badge>
              }
            >
              <dl className="detail-list">
                <div>
                  <dt>最后心跳（UTC）</dt>
                  <dd>{recorded(data.node.last_seen_at)}</dd>
                </div>
                <div>
                  <dt>心跳有效期</dt>
                  <dd>{data.freshness_seconds} 秒</dd>
                </div>
                <div>
                  <dt>服务器时间（UTC）</dt>
                  <dd>{dateUtc(data.server_time)}</dd>
                </div>
                {data.node.machine_id !== null && (
                  <div>
                    <dt>所属机器</dt>
                    <dd>
                      <a href="/admin/machines">机器 #{data.node.machine_id}</a>
                    </dd>
                  </div>
                )}
              </dl>
            </Panel>
            {!live && (
              <Alert kind="info">
                {data.node.enabled
                  ? "节点没有有效的近期心跳。下面的资源和运行指标仅供查看最后记录，在线连接列表已停止计入该节点。"
                  : "节点已停用。保留的资源和运行指标仅供核对历史状态，不计入在线连接。"}
              </Alert>
            )}
            {data.warnings.length > 0 && (
              <Alert>
                {data.warnings
                  .map((warning) => warningNames[warning] ?? "部分指标异常")
                  .join("；")}
                。
              </Alert>
            )}
            <Panel
              title="资源快照"
              description="心跳与资源采样分别计时；重复拉取配置不会刷新资源时间。"
            >
              <SnapshotLabel snapshot={data.status} time={currentTime} />
              {data.status.state === "unknown" && (
                <p className="tiny muted">
                  这是升级前保留的快照，无法判断采样时间。等待节点重新上报后恢复时效判断。
                </p>
              )}
              {status ? (
                <div className="telemetry-resources">
                  <div className="telemetry-resource">
                    <div className="row-between">
                      <strong>CPU</strong>
                      <span>
                        {status.cpu === null
                          ? "未提供"
                          : `${status.cpu.toFixed(1)}%`}
                      </span>
                    </div>
                    <meter
                      aria-label="CPU 使用率"
                      min={0}
                      max={100}
                      value={status.cpu ?? 0}
                    />
                    <p>节点上报的处理器使用率</p>
                  </div>
                  <Resource label="内存" item={status.mem} />
                  <Resource label="交换区" item={status.swap} />
                  <Resource label="磁盘" item={status.disk} />
                </div>
              ) : (
                <Empty
                  title="暂无资源快照"
                  description="节点发送 status 后会显示 CPU、内存、交换区与磁盘用量。"
                />
              )}
            </Panel>
            <Panel
              title="运行指标"
              description="节点自身报告的运行计数，不等于授权用户数或物理设备数。"
            >
              <SnapshotLabel snapshot={data.metrics} time={currentTime} />
              {metrics ? (
                <>
                  <div className="stats-grid">
                    <Stat
                      label="节点运行时长"
                      value={uptime(metrics.uptime)}
                      detail="来自节点 uptime"
                      icon="refresh"
                    />
                    <Stat
                      label="节点活跃连接"
                      value={value(metrics.active_connections)}
                      detail={`累计连接 ${value(metrics.total_connections)}`}
                      icon="globe"
                    />
                    <Stat
                      label="节点入站速率"
                      value={
                        metrics.inbound_speed === null
                          ? "未提供"
                          : `${bytes(metrics.inbound_speed)}/s`
                      }
                      detail="节点报告方向，字节 / 秒"
                      icon="chart"
                    />
                    <Stat
                      label="节点出站速率"
                      value={
                        metrics.outbound_speed === null
                          ? "未提供"
                          : `${bytes(metrics.outbound_speed)}/s`
                      }
                      detail="节点报告方向，字节 / 秒"
                      icon="chart"
                    />
                  </div>
                  <dl className="detail-list">
                    <div>
                      <dt>系统负载 · 1 / 5 / 15 分钟</dt>
                      <dd>
                        {metrics.load
                          .map((item) =>
                            item === null ? "—" : item.toFixed(2),
                          )
                          .join(" / ")}
                      </dd>
                    </div>
                    <div>
                      <dt>协程</dt>
                      <dd>{value(metrics.goroutines)}</dd>
                    </div>
                    <div>
                      <dt>节点自报活跃 / 总用户</dt>
                      <dd>
                        {value(metrics.active_users)} /{" "}
                        {value(metrics.total_users)}
                      </dd>
                    </div>
                    <div>
                      <dt>内核进程状态</dt>
                      <dd>
                        {metrics.kernel_status === null
                          ? "未提供"
                          : metrics.kernel_status
                            ? "运行"
                            : "未运行"}
                      </dd>
                    </div>
                  </dl>
                  {metrics.kernel_status === false && (
                    <Alert>节点报告内核进程未运行，请检查节点服务。</Alert>
                  )}
                  {metrics.cpu_per_core.length > 0 && (
                    <div
                      className="telemetry-cores"
                      aria-label="逐核心 CPU 使用率"
                    >
                      {metrics.cpu_per_core.map((cpu, index) => (
                        <div key={index}>
                          <span>CPU {index + 1}</span>
                          <meter
                            min={0}
                            max={100}
                            value={cpu}
                            aria-label={`CPU ${index + 1} 使用率`}
                          />
                          <strong>{cpu.toFixed(1)}%</strong>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <Empty
                  title="暂无运行指标"
                  description="节点通过 V2 report 的 metrics 上报后，会显示速率、连接、负载与运行时长。"
                />
              )}
            </Panel>
            {status?.kernel_status === false && (
              <Alert>
                资源上报显示内核进程未运行，请核对节点服务及采样时间。
              </Alert>
            )}
            <Panel
              title="在线连接"
              description="仅列出启用节点上、最近 180 秒仍有报告且当前拥有有效权限的账户。连接数按节点上报统计，不等同于设备数。"
              action={
                <Badge>
                  {!live
                    ? "0"
                    : summaryFresh
                      ? data.connections.users
                      : "待刷新"}
                  {data.connections.capped && summaryFresh ? "+" : ""} 个账户
                </Badge>
              }
            >
              <p className="text-small muted">
                查询时有效连接合计：
                {!live
                  ? "0"
                  : summaryFresh
                    ? BigInt(data.connections.connections).toLocaleString(
                        "zh-CN",
                      )
                    : "快照已过期，请刷新"}
                {data.connections.capped && summaryFresh ? "+" : ""}。
                {data.connections.capped
                  ? `摘要最多统计 ${data.connections.sampled_limit} 个账户，请继续分页查看。`
                  : "记录过期或账户失去权限后会从列表移除。"}
              </p>
              <QueryState
                loading={online.loading && !online.data}
                error={online.error}
                retry={online.reload}
              >
                {rows.length ? (
                  <div className="table-scroll">
                    <table
                      role="table"
                      className="data-table admin-responsive-table"
                    >
                      <thead role="rowgroup">
                        <tr role="row">
                          <th role="columnheader" scope="col">
                            用户
                          </th>
                          <th role="columnheader" scope="col">
                            连接数
                          </th>
                          <th role="columnheader" scope="col">
                            上报时间（UTC）
                          </th>
                          <th role="columnheader" scope="col">
                            过期时间（UTC）
                          </th>
                        </tr>
                      </thead>
                      <tbody role="rowgroup">
                        {rows.map((item) => (
                          <tr role="row" key={item.user_id}>
                            <td
                              role="cell"
                              data-label="用户"
                              className="admin-card-primary"
                            >
                              <strong>{item.email}</strong>
                              <div className="table-secondary">
                                #{item.user_id}
                              </div>
                            </td>
                            <td role="cell" data-label="连接数">
                              {value(item.connections)}
                            </td>
                            <td role="cell" data-label="上报时间（UTC）">
                              {dateUtc(item.seen_at)}
                            </td>
                            <td role="cell" data-label="过期时间（UTC）">
                              {dateUtc(item.expires_at)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty
                    title="暂无有效在线连接"
                    description="节点尚未报告、记录已过期或用户已失去权限时，列表为空。"
                  />
                )}
                <Pagination
                  page={page}
                  more={!!online.data?.has_more && live}
                  loading={online.loading}
                  onChange={setPage}
                />
              </QueryState>
            </Panel>
          </>
        )}
      </QueryState>
    </div>
  );
}
export function NodeTelemetryPage() {
  const initial = Number(
    new URLSearchParams(window.location.search).get("node_id"),
  );
  const [selected, setSelected] = useState<number | null>(
    Number.isSafeInteger(initial) && initial > 0 && initial <= 2147483647
      ? initial
      : null,
  );
  const [search, setSearch] = useState(""),
    [keyword, setKeyword] = useState(""),
    [page, setPage] = useState(1);
  const list = useQuery<TelemetryNodeList>(
    selected === null
      ? base + `/nodes?page=${page}&search=${encodeURIComponent(keyword)}`
      : null,
  );
  const select = (id: number | null) => {
    setSelected(id);
    window.history.replaceState(
      {},
      "",
      id === null
        ? "/admin/node-telemetry"
        : "/admin/node-telemetry?node_id=" + id,
    );
  };
  const filter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setKeyword(search.trim());
    setPage(1);
    list.reload();
  };
  return (
    <div className="node-telemetry-page">
      <PageHeader
        title="节点监控"
        description="查看节点心跳、资源与连接快照，独立核对每类数据的采样时间。"
      />
      {selected === null ? (
        <Panel
          title="选择节点"
          description="可搜索节点名称，停用节点仍可查看最后快照。"
        >
          <form className="filter-bar" onSubmit={filter}>
            <Input
              aria-label="搜索监控节点"
              value={search}
              maxLength={100}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="节点名称"
            />
            <Button type="submit" variant="secondary">
              搜索节点
            </Button>
            <Button variant="ghost" onClick={list.reload}>
              刷新节点列表
            </Button>
          </form>
          <QueryState
            loading={list.loading}
            error={list.error}
            retry={list.reload}
          >
            {list.data?.items.length ? (
              <div className="telemetry-node-grid">
                {list.data.items.map((node) => (
                  <button
                    key={node.id}
                    className="telemetry-node"
                    onClick={() => select(node.id)}
                  >
                    <div className="row-between">
                      <strong>{node.name}</strong>
                      <Badge tone={node.online ? "green" : "neutral"}>
                        {heartbeatNames[node.heartbeat_state]}
                      </Badge>
                    </div>
                    <p>
                      {node.type.toUpperCase()} · {node.host}:{node.port}
                    </p>
                    <span className="tiny muted">
                      最后心跳 {recorded(node.last_seen_at)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <Empty
                title={keyword ? "没有匹配的节点" : "尚未添加节点"}
                description="在节点管理中添加节点后，即可查看上报状态。"
              />
            )}
            <Pagination
              page={page}
              more={!!list.data?.has_more}
              loading={list.loading}
              onChange={setPage}
            />
          </QueryState>
        </Panel>
      ) : (
        <NodeDetails key={selected} id={selected} onBack={() => select(null)} />
      )}
    </div>
  );
}
