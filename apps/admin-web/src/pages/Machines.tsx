import { EditorDialog } from "./EditorDialog";
import "./ResponsiveTable.css";
import { TableAction } from "./TableAction";
import { useState, type FormEvent } from "react";
import {
  ADMIN,
  api,
  type Machine,
  type MachineCredential,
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
  Modal,
  PageHeader,
  Pager,
  Panel,
  QueryState,
  date,
  messageOf,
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
        <p className="tiny muted">
          停用后，机器凭据立即失效。已配置的独立节点密钥和共享节点密钥继续可用；若需停止所有接入，请同时停用对应节点。
        </p>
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
    <Modal title={machine.name + " · 节点与负载"} wide onClose={onClose}>
      <div className="stack">
        <div className="row-between">
          <h3>绑定节点</h3>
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
            <Empty
              title="尚未绑定节点"
              description="在节点管理中编辑节点并选择所属机器。"
            />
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
        <p className="tiny muted">
          每分钟采样一次，最多保留 24 小时。此处显示范围内最近 60
          次采样，时间按升序排列。
        </p>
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
            <Empty
              title="暂无负载采样"
              description="接入机器后，上报的 CPU、内存、磁盘和网速将在这里显示。"
            />
          )}
        </QueryState>
      </div>
    </Modal>
  );
}
export function MachinesPage() {
  const [page, setPage] = useState(1),
    query = useQuery<Machine[]>(base + "/fetch?page=" + page),
    [edit, setEdit] = useState<Machine | null | undefined>(),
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
      <div className="admin-list-toolbar">
        <Button variant="secondary" onClick={() => setEdit(null)}>
          添加服务器
        </Button>
      </div>
      <Panel className="admin-list-panel">
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      机器
                    </th>
                    <th role="columnheader" scope="col">
                      节点数
                    </th>
                    <th role="columnheader" scope="col">
                      连接状态
                    </th>
                    <th role="columnheader" scope="col">
                      最近负载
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
                  {query.data.map((machine) => (
                    <tr role="row" key={machine.id}>
                      <td
                        role="cell"
                        data-label="机器"
                        className="admin-card-primary"
                      >
                        <div className="admin-card-value">
                          <strong className="table-main">{machine.name}</strong>
                          <div className="table-secondary">
                            #{machine.id} · {machine.notes || "无备注"}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="节点数"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          {machine.servers_count}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="连接状态"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          <Badge
                            tone={
                              !machine.is_active
                                ? "neutral"
                                : machine.last_seen_at &&
                                    machine.last_seen_at >
                                      Date.now() / 1000 - 180
                                  ? "green"
                                  : "amber"
                            }
                          >
                            {!machine.is_active
                              ? "已停用"
                              : machine.last_seen_at &&
                                  machine.last_seen_at > Date.now() / 1000 - 180
                                ? "在线"
                                : "无近期心跳"}
                          </Badge>
                          <div className="table-secondary">
                            {machine.last_seen_at
                              ? date(machine.last_seen_at, true)
                              : "尚未连接"}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="最近负载"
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
                                {date(machine.load_status.updated_at, true)}
                              </div>
                            </>
                          ) : (
                            "暂无上报"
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
                            label="节点 / 负载"
                            onClick={() => setDetails(machine)}
                          />
                          <TableAction
                            icon="key"
                            label="轮换密钥"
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
            <Empty
              title="还没有机器"
              description="添加服务器并把节点关联到它，配置节点端的机器模式。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      <Panel title="机器模式接入" className="section-gap">
        <div className="stack-sm">
          <p className="text-small muted">
            节点端配置 API 域名、机器编号和机器 token；可通过 POST
            /api/v2/server/machine/nodes 获取已启用线路。请使用 HTTPS，优先把
            token 放在请求正文或 Authorization 请求头。
          </p>
          <p className="tiny muted">
            创建和轮换时显示一次密钥，关闭后无法找回。绑定机器不会撤销现有节点凭据。WebSocket
            通知暂未提供，节点端按 60 秒轮询同步。
          </p>
        </div>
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
          title={action.kind === "rotate" ? "轮换机器密钥" : "删除机器"}
          onClose={() => {
            if (!busy) setAction(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>
              {action.kind === "rotate"
                ? `轮换 ${action.machine.name} 的密钥后，旧机器凭据立即失效，请更新节点端配置。`
                : `删除 ${action.machine.name} 将解除 ${action.machine.servers_count} 个节点的绑定并删除负载历史，节点本身和独立凭据保留。`}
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
                {action.kind === "rotate" ? "确认轮换" : "确认删除"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {credential && (
        <Modal title="保存机器密钥" onClose={() => setCredential(null)}>
          <div className="stack">
            <Alert kind="success">
              机器 #{credential.id} 的密钥已生成。请复制保存并配置到节点端。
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
            <p className="tiny muted">此密钥只显示一次，关闭后不能再次查看。</p>
            <Field
              label="安装命令"
              hint="在目标 Linux 服务器执行，安装 xboard-node 并绑定这台服务器。"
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
