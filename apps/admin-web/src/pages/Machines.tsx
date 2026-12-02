import { EditorDialog } from "./EditorDialog";
import "./ResponsiveTable.css";
import "./MachineList.css";
import { DataTablePager } from "./DataTablePager";
import { TableAction } from "./TableAction";
import { useEffect, useState, type FormEvent } from "react";
import {
  ADMIN,
  api,
  type Machine,
  type MachineCredential,
  type MachineDirectory,
  type MachineNode,
  type MachineLoadSample,
} from "@xboard/api-client";
import {
  Alert,
  Badge,
  Button,
  CopyButton,
  Empty,
  Field,
  Input,
  Icon,
  Modal,
  PageHeader,
  Panel,
  QueryState,
  date,
  messageOf,
  bytes,
  useQuery,
} from "@xboard/ui";

const base = ADMIN + "/server/machine";
const percentage = (used: number, total: number) =>
  total > 0 ? `${Math.round((used / total) * 100)}%` : "—";
function Editor({
  machine,
  onClose,
  onSaved,
}: {
  machine: Machine | null;
  onClose: () => void;
  onSaved: (credential?: MachineCredential) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const result = await api.post<MachineCredential | boolean>(
        base + "/save",
        {
          ...(machine ? { id: machine.id } : {}),
          name: String(form.get("name")),
          notes: String(form.get("notes")) || null,
          is_active: form.get("is_active") === "on",
        },
      );
      onSaved(typeof result === "object" ? result : undefined);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <EditorDialog
      compact
      title={machine ? "编辑服务器" : "新建服务器"}
      description={
        machine
          ? "修改服务器名称、备注或启用状态。"
          : "当你希望一台服务器承载多个节点时，再创建服务器记录。"
      }
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="stack"
        onSubmit={(event) => {
          void save(event);
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Field label="服务器名称">
          <Input
            name="name"
            required
            maxLength={255}
            placeholder="例如 HK-01"
            defaultValue={machine?.name ?? ""}
          />
        </Field>
        <Field label="备注">
          <textarea
            name="notes"
            rows={3}
            placeholder="关于此服务器的可选备注"
            maxLength={4000}
            defaultValue={machine?.notes ?? ""}
          />
        </Field>
        <label className="checkbox">
          <input
            type="checkbox"
            name="is_active"
            defaultChecked={machine?.is_active ?? true}
          />
          启用服务器
        </label>
        <p className="tiny muted">禁用后 xboard-node 将不再使用此服务器。</p>
        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button type="submit" loading={busy}>
            {machine ? "更新" : "提交"}
          </Button>
        </div>
      </form>
    </EditorDialog>
  );
}
function Details({
  machine,
  onClose,
}: {
  machine: Machine;
  onClose: () => void;
}) {
  const [hours, setHours] = useState(24),
    nodes = useQuery<MachineNode[]>(base + "/nodes?machine_id=" + machine.id),
    history = useQuery<MachineLoadSample[]>(
      base + `/history?machine_id=${machine.id}&range_hours=${hours}&limit=60`,
    );
  return (
    <Modal title="服务器详情" description={machine.name} wide onClose={onClose}>
      <div className="stack">
        <div className="row-between">
          <h3>关联节点</h3>
          <Button
            variant="secondary"
            onClick={() => {
              nodes.reload();
              history.reload();
            }}
          >
            刷新
          </Button>
        </div>
        <QueryState
          loading={nodes.loading}
          error={nodes.error}
          retry={nodes.reload}
        >
          {nodes.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      节点
                    </th>
                    <th role="columnheader" scope="col">
                      协议 / 地址
                    </th>
                    <th role="columnheader" scope="col">
                      状态
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {nodes.data.map((node) => (
                    <tr role="row" key={node.id}>
                      <td role="cell">
                        #{node.id} · {node.name}
                      </td>
                      <td role="cell">
                        {node.type.toUpperCase()} · {node.host}:{node.port}
                      </td>
                      <td role="cell">
                        <Badge tone={node.enabled ? "green" : "neutral"}>
                          {node.enabled ? "启用" : "停用"}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="暂无绑定节点。" />
          )}
        </QueryState>
        <div className="row-between">
          <h3>负载历史</h3>
          <select
            aria-label="负载历史范围"
            value={hours}
            onChange={(event) => setHours(Number(event.target.value))}
          >
            {[1, 6, 24].map((value) => (
              <option key={value} value={value}>
                最近 {value} 小时
              </option>
            ))}
          </select>
        </div>

        <QueryState
          loading={history.loading}
          error={history.error}
          retry={history.reload}
        >
          {history.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      时间
                    </th>
                    <th role="columnheader" scope="col">
                      CPU
                    </th>
                    <th role="columnheader" scope="col">
                      内存
                    </th>
                    <th role="columnheader" scope="col">
                      磁盘
                    </th>
                    <th role="columnheader" scope="col">
                      入 / 出网速
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {history.data.map((sample) => (
                    <tr role="row" key={sample.recorded_at}>
                      <td role="cell">{date(sample.recorded_at, true)}</td>
                      <td role="cell">{sample.cpu.toFixed(1)}%</td>
                      <td role="cell">
                        {percentage(sample.mem_used, sample.mem_total)}
                      </td>
                      <td role="cell">
                        {percentage(sample.disk_used, sample.disk_total)}
                      </td>
                      <td role="cell">
                        {sample.net_in_speed == null
                          ? "—"
                          : `${sample.net_in_speed} / ${sample.net_out_speed} B/s`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="暂无历史负载数据" />
          )}
        </QueryState>
      </div>
    </Modal>
  );
}
const statusOptions = {
  online: "在线",
  offline: "离线",
  inactive: "已禁用",
  never: "从未上报",
};
const nodeOptions = {
  with_nodes: "已承载节点",
  idle_nodes: "空闲服务器",
  high_load: "高负载",
};
function MachineFilter({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: Record<string, string>;
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  return (
    <details
      className="machine-filter"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}
    >
      <summary aria-label={label}>
        <Icon name="plus" size={14} />
        {label}
        {selected.length > 0 && <span>{selected.length}</span>}
      </summary>
      <div className="machine-filter-options" role="group" aria-label={label}>
        {Object.entries(options).map(([value, text]) => (
          <label key={value} className="checkbox">
            <input
              type="checkbox"
              checked={selected.includes(value)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, value]
                    : selected.filter((item) => item !== value),
                )
              }
            />
            {text}
          </label>
        ))}
      </div>
    </details>
  );
}
export function MachinesPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [search, setSearch] = useState("");
  const [statuses, setStatuses] = useState<string[]>([]);
  const [nodeStates, setNodeStates] = useState<string[]>([]);
  const params = new URLSearchParams({
    details: "1",
    page: String(page),
    page_size: String(pageSize),
    search,
  });
  for (const status of statuses) params.append("status", status);
  for (const nodeState of nodeStates) params.append("nodes", nodeState);
  const query = useQuery<MachineDirectory>(base + "/fetch?" + params);
  const [summary, setSummary] = useState<MachineDirectory["summary"] | null>(
    null,
  );
  useEffect(() => {
    if (query.data) setSummary(query.data.summary);
  }, [query.data]);
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") query.reload();
    };
    const interval = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [query.reload]);
  const total = query.data?.total;
  useEffect(() => {
    if (total !== undefined && !query.loading)
      setPage((current) =>
        Math.min(current, Math.max(1, Math.ceil(total / pageSize))),
      );
  }, [total, pageSize, query.loading]);
  const [edit, setEdit] = useState<Machine | null | undefined>(),
    [details, setDetails] = useState<Machine | null>(null),
    [action, setAction] = useState<{
      machine: Machine;
      kind: "rotate" | "drop";
    } | null>(null),
    [credential, setCredential] = useState<MachineCredential | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const execute = async () => {
    if (!action) return;
    setBusy(true);
    setError("");
    try {
      if (action.kind === "rotate")
        setCredential(
          await api.post<MachineCredential>(base + "/resetToken", {
            id: action.machine.id,
          }),
        );
      else await api.post(base + "/drop", { id: action.machine.id });
      setAction(null);
      query.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="服务器管理"
        description="用于查看服务器健康、负载与承载节点，并从运维视角快捷发起节点操作。"
      />
      {summary && (
        <div className="machine-summary" aria-label="服务器统计">
          {(
            [
              ["total", "服务器总数", "grid"],
              ["online", "在线服务器", "check"],
              ["offline", "离线/失联", "close"],
              ["high_load", "高负载", "chart"],
              ["nodes", "节点数", "layers"],
            ] as const
          ).map(([key, label, icon]) => (
            <div key={key} data-metric={key}>
              <div>
                <span>{label}</span>
                <strong>{summary[key]}</strong>
              </div>
              <i aria-hidden="true">
                <Icon name={icon} size={14} />
              </i>
            </div>
          ))}
        </div>
      )}
      <div className="admin-list-toolbar machine-toolbar">
        <Button variant="secondary" onClick={() => setEdit(null)}>
          添加服务器
        </Button>
        <Input
          type="search"
          maxLength={255}
          aria-label="搜索服务器"
          placeholder="搜索服务器名称、备注或 SID..."
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
        <MachineFilter
          label="状态"
          options={statusOptions}
          selected={statuses}
          onChange={(values) => {
            setStatuses(values);
            setPage(1);
          }}
        />
        <MachineFilter
          label="节点"
          options={nodeOptions}
          selected={nodeStates}
          onChange={(values) => {
            setNodeStates(values);
            setPage(1);
          }}
        />
        {(search || statuses.length > 0 || nodeStates.length > 0) && (
          <Button
            variant="ghost"
            onClick={() => {
              setSearch("");
              setStatuses([]);
              setNodeStates([]);
              setPage(1);
            }}
          >
            重置
          </Button>
        )}
        {summary && (
          <div className="machine-toolbar-counts">
            <Badge>
              在线: {summary.online}/{summary.total}
            </Badge>{" "}
            <Badge>高负载: {summary.high_load}</Badge>
          </div>
        )}
      </div>
      <p className="machine-list-hint">
        适合集中查看服务器在线情况、承载节点数量与资源压力。
      </p>
      <Panel className="admin-list-panel">
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.items.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      服务器名称
                    </th>
                    <th role="columnheader" scope="col">
                      状态
                    </th>
                    <th role="columnheader" scope="col">
                      负载
                    </th>
                    <th role="columnheader" scope="col">
                      节点数
                    </th>
                    <th role="columnheader" scope="col">
                      最后心跳
                    </th>
                    <th
                      role="columnheader"
                      scope="col"
                      className="admin-actions-column"
                    >
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {query.data.items.map((machine) => (
                    <tr role="row" key={machine.id}>
                      <td
                        role="cell"
                        data-label="服务器名称"
                        className="admin-card-primary"
                      >
                        <div className="admin-card-value">
                          <strong className="table-main">{machine.name}</strong>
                          <div className="table-secondary">
                            SID:{machine.id}
                            {machine.notes && " · " + machine.notes}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="状态"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          <Badge
                            tone={
                              machine.status === "online"
                                ? "green"
                                : machine.status === "inactive"
                                  ? "neutral"
                                  : "amber"
                            }
                          >
                            {statusOptions[machine.status]}
                          </Badge>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="负载"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          {machine.load_status ? (
                            <>
                              <span>
                                CPU {machine.load_status.cpu.toFixed(1)}% · 内存{" "}
                                {percentage(
                                  machine.load_status.mem.used,
                                  machine.load_status.mem.total,
                                )}
                              </span>
                              <div className="table-secondary">
                                DISK {bytes(machine.load_status.disk.used)} /{" "}
                                {bytes(machine.load_status.disk.total)}
                              </div>
                            </>
                          ) : (
                            "暂无负载数据"
                          )}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="节点数"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          {machine.servers_count}
                          <div className="table-secondary">
                            {machine.servers_count ? "已承载节点" : "暂无承载"}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="最后心跳"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          {machine.last_seen_at
                            ? date(machine.last_seen_at, true)
                            : "从未上报"}
                          {machine.load_status && (
                            <div className="table-secondary">
                              负载上报:{" "}
                              {date(machine.load_status.updated_at, true)}
                            </div>
                          )}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="操作"
                        className="admin-card-actions"
                      >
                        <div className="admin-table-actions">
                          <TableAction
                            icon="edit"
                            label="编辑"
                            onClick={() => setEdit(machine)}
                          />
                          <TableAction
                            icon="details"
                            label="服务器详情"
                            onClick={() => setDetails(machine)}
                          />
                          <TableAction
                            icon="key"
                            label="重置 Token"
                            onClick={() => {
                              setAction({ machine, kind: "rotate" });
                              setError("");
                            }}
                          />
                          <TableAction
                            icon="delete"
                            label="删除"
                            onClick={() => {
                              setAction({ machine, kind: "drop" });
                              setError("");
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="暂无数据" />
          )}
          {query.data && (
            <DataTablePager
              page={page}
              pageSize={pageSize}
              total={query.data.total}
              selected={0}
              pageSizes={[10, 20, 30, 40, 50, 100, 500]}
              onPageChange={setPage}
              onPageSizeChange={(next) => {
                setPageSize(next);
                setPage(1);
              }}
            />
          )}
        </QueryState>
      </Panel>
      {edit !== undefined && (
        <Editor
          machine={edit}
          onClose={() => setEdit(undefined)}
          onSaved={(value) => {
            setEdit(undefined);
            if (value) setCredential(value);
            query.reload();
          }}
        />
      )}
      {details && (
        <Details machine={details} onClose={() => setDetails(null)} />
      )}
      {action && (
        <Modal
          title={
            action.kind === "rotate" ? "确认重置 Token？" : "确认删除服务器？"
          }
          onClose={() => {
            if (!busy) setAction(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>
              {action.kind === "rotate"
                ? "旧 Token 将立即失效，xboard-node 需要重新配置新 Token。"
                : `「${action.machine.name}」的关联节点将自动解绑（不会被删除），此操作不可撤销。`}
            </p>
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setAction(null)}
              >
                取消
              </Button>
              <Button
                loading={busy}
                onClick={() => {
                  void execute();
                }}
              >
                {action.kind === "rotate" ? "重置 Token" : "删除"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {credential && (
        <Modal title="服务器 Token" onClose={() => setCredential(null)}>
          <div className="stack">
            <Alert kind="success">
              服务器 #{credential.id} 的 Token 已生成。
            </Alert>
            <div className="subscription-link">
              <input
                aria-label="新机器密钥"
                readOnly
                value={credential.token}
                onFocus={(event) => event.currentTarget.select()}
              />
              <CopyButton value={credential.token} />
            </div>
            <p className="tiny muted">
              此 Token 仅显示一次，请复制后妥善保管。
            </p>
            <Field
              label="安装命令"
              hint="需要 root 或 sudo 权限，且目标服务器需为支持 systemd 的 Linux。"
            >
              <textarea
                aria-label="机器安装命令"
                className="mono"
                rows={5}
                value={credential.install_command}
                readOnly
                onFocus={(event) => event.currentTarget.select()}
              />
            </Field>
            <CopyButton
              value={credential.install_command}
              label="复制安装命令"
            />
            <Button onClick={() => setCredential(null)}>我已保存</Button>
          </div>
        </Modal>
      )}
    </>
  );
}
