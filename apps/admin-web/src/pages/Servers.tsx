import { adminBytes } from "./format";
import { TableColumns, SortHeading } from "./TableColumns";
import { StatusSwitch } from "./StatusSwitch";
import "./ResponsiveTable.css";
import { RowActions } from "./RowActions";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import "./Servers.css";
import { DynamicRateFields, NodeRoutesFields } from "./NodeOperationFields";
import { NodeConfigFields } from "./NodeConfigFields";
import { GroupEditor } from "./GroupEditor";
import {
  NodeTagsField,
  NodeGroupsField,
  parseNodeTags,
} from "./ServerCollectionFields";
import {
  NodeBulkOperation,
  nodeActionNames,
  type NodeAction,
} from "./NodeBulkOperation";
import {
  ProtocolEditor,
  defaultProtocolSettings,
  settingsForProtocol,
} from "./ProtocolEditor";
import {
  api,
  ADMIN,
  type AdminNode,
  type Group,
  type Machine,
  type ProtocolSettings,
} from "@xboard/api-client";
import {
  serverInput,
  protocol,
  protocolSettings,
  type SubscriptionInput,
  type SubscriptionOutput,
  type NodeRoute,
  type RateTimeRange,
} from "@xboard/contracts";
import {
  useQuery,
  useRequestId,
  Pager,
  PageHeader,
  Panel,
  Button,
  Icon,
  Badge,
  QueryState,
  Empty,
  Modal,
  Alert,
  Input,
  Field,
  CopyButton,
  formatNames,
  messageOf,
} from "@xboard/ui";

function PortHint({
  label,
  id,
  children,
}: {
  label: string;
  id: string;
  children: string;
}) {
  return (
    <span className="server-port-help">
      <button type="button" aria-label={label + "说明"} aria-describedby={id}>
        ?
      </button>
      <span role="tooltip" id={id}>
        {children}
      </span>
    </span>
  );
}

function ServerEditor({
  node,
  groups,
  machines,
  parents,
  routes,
  onClose,
  onSaved,
}: {
  node: AdminNode | null;
  groups: ReturnType<typeof useQuery<Group[]>>;
  machines: Machine[];
  parents: AdminNode[];
  routes: NodeRoute[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const request = useRequestId();
  const formId = useId();
  const groupTrigger = useRef<HTMLButtonElement | null>(null);
  const [groupNotice, setGroupNotice] = useState("");
  const [parentId, setParentId] = useState<number | null>(
      node?.parent_id ?? null,
    ),
    [routeIds, setRouteIds] = useState<number[]>(node?.route_ids ?? []),
    [rateEnabled, setRateEnabled] = useState(!!node?.rate_time_enable),
    [ranges, setRanges] = useState<RateTimeRange[]>(
      node?.rate_time_ranges ?? [],
    ),
    [tags, setTags] = useState<string[]>(node?.tags ?? []),
    [creatingGroup, setCreatingGroup] = useState(false);
  useEffect(() => {
    if (!creatingGroup && groupTrigger.current) {
      groupTrigger.current.focus();
      groupTrigger.current = null;
    }
  }, [creatingGroup]);
  const parent = parents.find((item) => item.id === parentId);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [type, setType] = useState<AdminNode["type"] | "">(node?.type ?? ""),
    [selected, setSelected] = useState<number[]>(
      node?.group_ids ?? (groups.data?.[0] ? [groups.data[0].id] : []),
    ),
    [protocolLocked, setProtocolLocked] = useState(false),
    [nodeConfigLocked, setNodeConfigLocked] = useState(false),
    [settings, setSettings] = useState<ProtocolSettings>(() =>
      protocolSettings.parse(
        node?.protocol_settings ?? defaultProtocolSettings,
      ),
    );
  const changeType = (next: AdminNode["type"]) => {
    setSettings(settingsForProtocol(settings, next));
    setType(next);
    setError("");
  };
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (protocolLocked || nodeConfigLocked) return;
    if (!parent && !type) {
      setError("请先选择协议类型");
      return;
    }
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const value = serverInput.parse({
        ...(node ? { id: node.id, revision: node.revision } : {}),
        code: form.get("code") || null,
        parent_id: parentId,
        ...(parent ? { parent_revision: parent.revision } : {}),
        route_ids: parent?.route_ids ?? routeIds,
        rate_time_enable: parent ? !!parent.rate_time_enable : rateEnabled,
        rate_time_ranges: parent?.rate_time_ranges ?? ranges,
        name: String(form.get("name")),
        type: parent?.type ?? String(form.get("type")),
        host: String(form.get("host")),
        port: Number(form.get("port")),
        server_port: parent?.server_port ?? Number(form.get("server_port")),
        group_ids: parent?.group_ids ?? selected,
        machine_id:
          !parent && form.get("machine_id")
            ? Number(form.get("machine_id"))
            : null,
        tags: parseNodeTags([...tags, String(form.get("tags") ?? "")]),
        rate_bps:
          parent?.rate_bps ?? Math.round(Number(form.get("rate")) * 10000),
        transfer_enable:
          parent?.transfer_enable ??
          Math.round(Number(form.get("transfer_enable")) * 1024 ** 3),
        show: form.get("show") === "on",
        enabled: form.get("enabled") === "on",
        sort: Number(form.get("sort")),
        protocol_settings: parent?.protocol_settings ?? settings,
      });
      await api.post(ADMIN + "/server/manage/save", {
        ...value,
        request_id: request.forPayload(value),
      });
      onSaved();
      onClose();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  const nodeDialog = (
    <Modal
      title={node ? "编辑节点" : "新建节点"}
      className="server-editor-dialog"
      description="管理所有节点，包括添加、删除、编辑等操作。"
      headerAside={
        <select
          name="type"
          form={formId}
          aria-label="协议类型"
          required
          disabled={busy || protocolLocked || nodeConfigLocked || !!parent}
          value={parent?.type ?? type}
          onChange={(event) =>
            changeType(event.target.value as AdminNode["type"])
          }
        >
          {!type && (
            <option value="" disabled>
              选择协议类型
            </option>
          )}
          {protocol.options.map((p) => (
            <option key={p} value={p}>
              {p === "socks"
                ? "SOCKS5"
                : p === "http"
                  ? "HTTP / HTTPS"
                  : p === "hysteria2"
                    ? "Hysteria 2"
                    : p === "anytls"
                      ? "AnyTLS"
                      : p === "naive"
                        ? "Naive"
                        : p.toUpperCase()}
            </option>
          ))}
        </select>
      }
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        id={formId}
        className="server-editor-form"
        onSubmit={(e) => {
          void save(e);
        }}
      >
        <div className="server-editor-body">
          {error && <Alert>{error}</Alert>}
          <section className="stack server-basic-fields">
            <div className="server-name-rate">
              <Field label="节点名称">
                <Input
                  name="name"
                  required
                  maxLength={100}
                  defaultValue={node?.name ?? ""}
                  placeholder="请输入节点名称"
                />
              </Field>
              <Field label="基础倍率">
                <Input
                  name="rate"
                  disabled={!!parent}
                  type="number"
                  min="0"
                  max="100"
                  step="0.0001"
                  required
                  key={parent?.id ?? "independent"}
                  defaultValue={
                    (parent?.rate_bps ?? node?.rate_bps ?? 10000) / 10000
                  }
                />
              </Field>
            </div>
            <DynamicRateFields
              enabled={parent ? !!parent.rate_time_enable : rateEnabled}
              onEnabled={setRateEnabled}
              ranges={parent?.rate_time_ranges ?? ranges}
              onRanges={setRanges}
              disabled={busy || !!parent}
            />
            <div className="server-limit-id">
              <div className="field">
                <label htmlFor={formId + "-traffic-limit"}>
                  流量限制 <small>(GB)</small>
                </label>
                <Input
                  id={formId + "-traffic-limit"}
                  name="transfer_enable"
                  disabled={!!parent}
                  type="number"
                  min="0"
                  max={Number.MAX_SAFE_INTEGER / 1024 ** 3}
                  step="any"
                  required
                  key={parent?.id ?? "independent"}
                  defaultValue={
                    (parent?.transfer_enable ?? node?.transfer_enable ?? 0) /
                    1024 ** 3
                  }
                  placeholder="0 表示不限制"
                />
              </div>
              <div className="field">
                <label htmlFor={formId + "-custom-id"}>
                  自定义节点ID<small>((选填))</small>
                </label>
                <Input
                  id={formId + "-custom-id"}
                  name="code"
                  defaultValue={node?.code ?? ""}
                  placeholder="请输入自定义节点ID"
                />
              </div>
            </div>
            <NodeTagsField value={tags} onChange={setTags} disabled={busy} />
            <NodeGroupsField
              groups={groups.data ?? []}
              value={parent?.group_ids ?? selected}
              onChange={setSelected}
              disabled={busy || !!parent}
              onCreate={(button) => {
                groupTrigger.current = button;
                setGroupNotice("");
                setCreatingGroup(true);
              }}
            />
            {groupNotice && <Alert kind="success">{groupNotice}</Alert>}
            {groups.error && (
              <Alert>
                {groups.error}{" "}
                <Button variant="ghost" onClick={groups.reload}>
                  重新加载权限组
                </Button>
              </Alert>
            )}
            <Field label="节点地址">
              <Input
                name="host"
                required
                defaultValue={node?.host ?? ""}
                placeholder="请输入节点域名或者IP"
                maxLength={253}
              />
            </Field>
            <div className="form-grid">
              <div className="field">
                <div className="server-port-label">
                  <label htmlFor={`${formId}-port`}>连接端口</label>
                  <PortHint label="连接端口" id={`${formId}-port-hint`}>
                    用户实际连接使用的端口号。如果使用了中转或隧道，这个端口可能与服务器实际监听的端口不同。
                  </PortHint>
                </div>
                <div className="server-port-control">
                  <Input
                    id={`${formId}-port`}
                    aria-describedby={`${formId}-port-hint`}
                    name="port"
                    type="number"
                    min="1"
                    max="65535"
                    required
                    placeholder="用户连接端口"
                    defaultValue={node?.port ?? 443}
                  />
                  <Button
                    variant="ghost"
                    disabled={!!parent}
                    aria-label="同步到服务端口"
                    title="同步到服务端口"
                    onClick={() => {
                      const input = document
                        .getElementById(formId)
                        ?.querySelector<HTMLInputElement>('[name="port"]');
                      const target = document
                        .getElementById(formId)
                        ?.querySelector<HTMLInputElement>(
                          '[name="server_port"]',
                        );
                      if (input && target) target.value = input.value;
                    }}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      aria-hidden="true"
                    >
                      <path d="M4 12h16m-6-6 6 6-6 6" />
                    </svg>
                  </Button>
                </div>
              </div>
              <div className="field">
                <div className="server-port-label">
                  <label htmlFor={`${formId}-server-port`}>服务端口</label>
                  <PortHint label="服务端口" id={`${formId}-server-port-hint`}>
                    服务器上的实际监听端口。
                  </PortHint>
                </div>
                <Input
                  name="server_port"
                  id={`${formId}-server-port`}
                  aria-describedby={`${formId}-server-port-hint`}
                  disabled={!!parent}
                  type="number"
                  min="1"
                  max="65535"
                  required
                  placeholder="请输入服务端口"
                  key={parent?.id ?? "independent"}
                  defaultValue={parent?.server_port ?? node?.server_port ?? 443}
                />
              </div>
            </div>
          </section>
          {parent ? (
            <p className="muted">
              协议配置继承自「{parent.name}」，请编辑父节点修改。
            </p>
          ) : type ? (
            <ProtocolEditor
              key={type}
              type={type}
              value={settings}
              onChange={setSettings}
              disabled={busy || nodeConfigLocked}
              onLock={setProtocolLocked}
            />
          ) : (
            <p className="server-protocol-prompt">请先选择协议类型</p>
          )}
          <section className="stack">
            <Field label="父级节点">
              <select
                value={parentId ?? ""}
                disabled={busy || protocolLocked || nodeConfigLocked}
                onChange={(event) =>
                  setParentId(
                    event.target.value ? Number(event.target.value) : null,
                  )
                }
              >
                <option value="">无</option>
                {parents
                  .filter(
                    (item) => item.parent_id === null && item.id !== node?.id,
                  )
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · #{item.id}
                    </option>
                  ))}
              </select>
            </Field>
            <NodeRoutesFields
              routes={routes}
              selected={parent?.route_ids ?? routeIds}
              onRoutes={setRouteIds}
              disabled={busy || !!parent}
            />
            <Field label="绑定服务器">
              <select
                name="machine_id"
                disabled={!!parent}
                defaultValue={node?.machine_id ?? ""}
              >
                <option value="">独立部署</option>
                {machines.map((machine) => (
                  <option key={machine.id} value={machine.id}>
                    {machine.name}
                    {machine.is_active ? "" : "（已停用）"}
                  </option>
                ))}
              </select>
            </Field>
            <div className="server-setting-row">
              <label className="server-setting-toggle">
                <span>启用节点</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="admin-status-switch"
                  name="enabled"
                  defaultChecked={node ? !!node.enabled : true}
                />
              </label>
              <label className="server-setting-toggle">
                <span>在订阅中显示</span>
                <input
                  type="checkbox"
                  role="switch"
                  className="admin-status-switch"
                  name="show"
                  defaultChecked={node ? !!node.show : true}
                />
              </label>
            </div>
          </section>
          <details className="server-advanced-settings">
            <summary>高级设置</summary>
            <div className="stack">
              <Field label="排序">
                <Input
                  name="sort"
                  type="number"
                  min="0"
                  step="1"
                  required
                  defaultValue={node?.sort ?? 0}
                />
              </Field>
              {!parent && type && (
                <NodeConfigFields
                  value={settings.node}
                  onChange={(node) => setSettings({ ...settings, node })}
                  disabled={busy || protocolLocked}
                  onEditing={setNodeConfigLocked}
                />
              )}
            </div>
          </details>
        </div>
        <div className="modal-actions">
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            loading={busy}
            disabled={protocolLocked || nodeConfigLocked}
          >
            提交
          </Button>
        </div>
      </form>
    </Modal>
  );
  return (
    <>
      {nodeDialog}
      {creatingGroup && (
        <GroupEditor
          onClose={() => setCreatingGroup(false)}
          reloadGroups={groups.reload}
          onSaved={() => setGroupNotice("创建成功")}
        />
      )}
    </>
  );
}

function Preview({
  nodes,
  onClose,
}: {
  nodes: AdminNode[];
  onClose: () => void;
}) {
  const [target, setTarget] = useState<SubscriptionInput["format"]>("clash"),
    [output, setOutput] = useState<SubscriptionOutput | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const worker = useRef<Worker | null>(null);
  useEffect(() => () => worker.current?.terminate(), []);
  const generate = () => {
    setBusy(true);
    setError("");
    worker.current?.terminate();
    const instance = new Worker(
      new URL("../workers/subscription.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.current = instance;
    const timeout = setTimeout(() => {
      instance.terminate();
      setBusy(false);
      setError("预览超时，请稍后重试。");
    }, 20000);
    instance.onerror = () => {
      clearTimeout(timeout);
      setBusy(false);
      setError("无法加载配置预览。");
      instance.terminate();
    };
    instance.onmessage = (
      e: MessageEvent<{
        ok: boolean;
        result?: SubscriptionOutput;
        error?: string;
      }>,
    ) => {
      clearTimeout(timeout);
      setBusy(false);
      if (e.data.ok && e.data.result) setOutput(e.data.result);
      else setError(e.data.error ?? "生成失败");
      instance.terminate();
    };
    try {
      const publicNodes = nodes
        .filter((n) => n.enabled && n.show)
        .map((n) => {
          const p = protocolSettings.parse(n.protocol_settings);
          return {
            id: n.id,
            subscription_id: n.subscription_id,
            name: n.name,
            protocol: n.type,
            host: n.host,
            port: n.port,
            tags: n.tags,
            tls: p.tls,
            transport: p.transport,
            cipher: p.cipher,
            flow: p.flow,
            ...(p.multiplex.enabled ? { multiplex: p.multiplex } : {}),
            ...(n.type === "vless" && p.encryption.enabled
              ? { encryption: p.encryption.encryption }
              : {}),
            ...(n.type === "shadowsocks" && p.cipher.startsWith("2022-")
              ? { ss2022: p.ss2022 }
              : {}),
            ...(n.type === "shadowsocks" && p.sip003.enabled
              ? { sip003: p.sip003 }
              : {}),
            ...(n.type === "hysteria2" ? { hysteria2: p.hysteria2 } : {}),
            ...(n.type === "tuic" ? { tuic: p.tuic } : {}),
            ...(n.type === "anytls"
              ? {
                  anytls: {
                    idle_session_check_interval:
                      p.anytls.idle_session_check_interval,
                    idle_session_timeout: p.anytls.idle_session_timeout,
                    min_idle_session: p.anytls.min_idle_session,
                  },
                }
              : {}),
          };
        });
      instance.postMessage({
        format: target,
        credential: "00000000-0000-4000-8000-000000000000",
        nodes: publicNodes,
      } satisfies SubscriptionInput);
    } catch (e) {
      clearTimeout(timeout);
      instance.terminate();
      setBusy(false);
      setError(messageOf(e));
    }
  };
  const display = () => {
    if (!output) return "";
    if (target === "quantumult_x" || target === "base64") {
      try {
        return new TextDecoder().decode(
          Uint8Array.from(atob(output.content), (c) => c.charCodeAt(0)),
        );
      } catch {
        return output.content;
      }
    }
    return output.content;
  };
  return (
    <Modal title="客户端配置预览" wide onClose={onClose}>
      <div className="stack">
        <Alert kind="info">
          使用示例凭据预览所有已启用且可见的节点，仅用于检查格式。用户实际订阅由套餐权限与账户凭据生成。
        </Alert>
        <div className="row">
          <select
            disabled={busy}
            aria-label="预览格式"
            value={target}
            onChange={(e) => {
              setTarget(e.target.value as SubscriptionInput["format"]);
              setOutput(null);
            }}
          >
            {Object.entries(formatNames).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
          <Button loading={busy} onClick={generate}>
            生成预览
          </Button>
        </div>
        {error && <Alert>{error}</Alert>}
        {output && (
          <>
            <div className="row-between">
              <Badge tone={output.count ? "green" : "neutral"}>
                {output.count} 条可用节点
              </Badge>
              <span className="tiny muted">
                {output.warnings.length} 条不支持的节点已跳过
              </span>
            </div>
            {output.count === 0 && (
              <Alert>当前格式没有可用节点，请调整客户端格式或节点设置。</Alert>
            )}
            <pre className="preview">{display()}</pre>
          </>
        )}
      </div>
    </Modal>
  );
}
export function ServersPage() {
  const [search, setSearch] = useState(""),
    [typeFilter, setTypeFilter] = useState(""),
    [machineFilter, setMachineFilter] = useState(""),
    [groupFilter, setGroupFilter] = useState(""),
    [sort, setSort] = useState("sort"),
    [direction, setDirection] = useState<"asc" | "desc">("asc"),
    [hidden, setHidden] = useState<string[]>([]),
    [visibilityBusy, setVisibilityBusy] = useState<number | null>(null);
  const columns = [
    { key: "machine", label: "部署方式" },
    { key: "host", label: "地址" },
    { key: "online", label: "在线人数" },
    { key: "rate", label: "倍率" },
    { key: "group_ids", label: "权限组" },
    { key: "traffic", label: "流量使用" },
  ];
  const [page, setPage] = useState(1),
    query = useQuery<AdminNode[]>(
      ADMIN +
        "/server/manage/getNodes?" +
        new URLSearchParams({
          page: String(page),
          search,
          type: typeFilter,
          machine: machineFilter,
          group: groupFilter,
          sort,
          direction,
        }),
    ),
    parents = useQuery<AdminNode[]>(ADMIN + "/server/manage/getNodes?all=1"),
    routes = useQuery<NodeRoute[]>(ADMIN + "/server/route/fetch?all=1"),
    groups = useQuery<Group[]>(ADMIN + "/server/group/fetch?all=1"),
    machines = useQuery<Machine[]>(ADMIN + "/server/machine/fetch?all=1"),
    [edit, setEdit] = useState<AdminNode | null | undefined>(undefined),
    [selectedNodes, setSelectedNodes] = useState<number[]>([]),
    [operation, setOperation] = useState<{
      action: NodeAction;
      nodes: AdminNode[];
    } | null>(null),
    [preview, setPreview] = useState(false),
    [rotate, setRotate] = useState<AdminNode | null>(null),
    [token, setToken] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const reload = () => {
    query.reload();
    parents.reload();
    setSelectedNodes([]);
  };
  const status = (node: AdminNode) => {
    if (!node.enabled) return { label: "已停用", tone: "neutral" as const };
    if (
      node.parent_id !== null &&
      !parents.data?.some(
        (parent) => parent.id === node.parent_id && parent.enabled,
      )
    )
      return { label: "父节点已停用", tone: "neutral" as const };
    if (node.transfer_enable > 0 && node.u >= node.transfer_enable - node.d)
      return { label: "流量已达上限", tone: "amber" as const };
    const recent =
      node.last_seen_at !== null &&
      node.last_seen_at > Date.now() / 1000 - 180 &&
      node.last_seen_at <= Date.now() / 1000;
    return recent
      ? { label: "在线", tone: "green" as const }
      : { label: "无近期上报", tone: "amber" as const };
  };
  const changeSort = (column: string, order: "asc" | "desc") => {
    setSort(column);
    setDirection(order);
    setPage(1);
  };
  const visibility = async (node: AdminNode) => {
    setVisibilityBusy(node.id);
    setError("");
    try {
      await api.post(ADMIN + "/server/manage/batchUpdate", {
        request_id: crypto.randomUUID(),
        nodes: [{ id: node.id, revision: node.revision }],
        show: !node.show,
      });
      reload();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setVisibilityBusy(null);
    }
  };
  const rotateToken = async () => {
    if (!rotate) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.post<{ token: string }>(
        ADMIN + "/server/manage/rotateToken",
        { id: rotate.id },
      );
      setToken(result.token);
      query.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="servers-header">
        <PageHeader
          title="节点管理"
          description="管理所有节点，包括添加、删除、编辑等操作。"
        />
        <div className="admin-list-toolbar">
          <div className="row-wrap">
            <a className="button button-secondary" href="/admin/node-routes">
              服务端路由
            </a>
            <Button variant="secondary" onClick={reload}>
              刷新
            </Button>
            <Button
              variant="secondary"
              disabled={!query.data?.length}
              onClick={() => setPreview(true)}
            >
              配置预览
            </Button>
            <Button
              disabled={
                !groups.data || !machines.data || !parents.data || !routes.data
              }
              onClick={() => setEdit(null)}
            >
              <Icon name="plus" size={16} />
              添加节点
            </Button>
          </div>
        </div>
      </div>
      {selectedNodes.length > 0 && (
        <Panel className="section-gap">
          <div className="row-wrap">
            <strong>已选 {selectedNodes.length} 个</strong>
            {(
              [
                "enable",
                "disable",
                "show",
                "hide",
                "sort",
                "resetTraffic",
                "delete",
              ] as const
            ).map((action) => (
              <Button
                key={action}
                variant="secondary"
                disabled={
                  action === "resetTraffic" &&
                  query.data?.some(
                    (node) =>
                      selectedNodes.includes(node.id) &&
                      node.parent_id !== null,
                  )
                }
                onClick={() =>
                  setOperation({
                    action,
                    nodes:
                      query.data?.filter((node) =>
                        selectedNodes.includes(node.id),
                      ) ?? [],
                  })
                }
              >
                批量{nodeActionNames[action]}
              </Button>
            ))}
            <Button variant="ghost" onClick={() => setSelectedNodes([])}>
              清除选择
            </Button>
          </div>
        </Panel>
      )}
      <Panel className="admin-list-panel">
        <div className="admin-list-toolbar">
          <Input
            aria-label="搜索节点"
            placeholder="搜索节点..."
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
            maxLength={100}
          />
          <select
            aria-label="节点类型筛选"
            value={typeFilter}
            onChange={(event) => {
              setTypeFilter(event.target.value);
              setPage(1);
            }}
          >
            <option value="">全部类型</option>
            {protocol.options.map((type) => (
              <option key={type} value={type}>
                {type.toUpperCase()}
              </option>
            ))}
          </select>
          <select
            aria-label="部署方式筛选"
            value={machineFilter}
            onChange={(event) => {
              setMachineFilter(event.target.value);
              setPage(1);
            }}
          >
            <option value="">全部部署方式</option>
            <option value="standalone">独立部署</option>
            {machines.data?.map((machine) => (
              <option key={machine.id} value={machine.id}>
                {machine.name}
              </option>
            ))}
          </select>
          <select
            aria-label="节点权限组筛选"
            value={groupFilter}
            onChange={(event) => {
              setGroupFilter(event.target.value);
              setPage(1);
            }}
          >
            <option value="">全部权限组</option>
            {groups.data?.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
          <TableColumns
            columns={columns}
            hidden={hidden}
            onChange={setHidden}
          />
        </div>
        {error && !rotate && <Alert>{error}</Alert>}
        <QueryState
          loading={query.loading}
          error={
            query.error ||
            groups.error ||
            machines.error ||
            parents.error ||
            routes.error
          }
          retry={() => {
            query.reload();
            groups.reload();
            machines.reload();
            parents.reload();
            routes.reload();
          }}
        >
          {query.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      <input
                        type="checkbox"
                        aria-label="选择当前页全部节点"
                        ref={(input) => {
                          if (input)
                            input.indeterminate =
                              !!query.data?.some((node) =>
                                selectedNodes.includes(node.id),
                              ) &&
                              !query.data?.every((node) =>
                                selectedNodes.includes(node.id),
                              );
                        }}
                        checked={
                          !!query.data?.length &&
                          query.data.every((node) =>
                            selectedNodes.includes(node.id),
                          )
                        }
                        onChange={(event) =>
                          setSelectedNodes(
                            event.target.checked
                              ? (query.data?.map((node) => node.id) ?? [])
                              : [],
                          )
                        }
                      />
                      <span className="admin-card-select-all">选择本页</span>
                    </th>
                    <th
                      role="columnheader"
                      scope="col"
                      aria-sort={
                        sort === "id"
                          ? direction === "asc"
                            ? "ascending"
                            : "descending"
                          : "none"
                      }
                    >
                      <SortHeading
                        label="节点ID"
                        column="id"
                        sort={sort}
                        direction={direction}
                        onChange={changeSort}
                      />
                    </th>
                    <th role="columnheader" scope="col">
                      显隐
                    </th>
                    <th role="columnheader" scope="col">
                      节点
                    </th>
                    {columns.map((column) => (
                      <th
                        role="columnheader"
                        scope="col"
                        key={column.key}
                        hidden={hidden.includes(column.key)}
                        aria-sort={
                          sort === column.key
                            ? direction === "asc"
                              ? "ascending"
                              : "descending"
                            : "none"
                        }
                      >
                        {column.key === "online" ? (
                          <SortHeading
                            label={column.label}
                            column={column.key}
                            sort={sort}
                            direction={direction}
                            onChange={changeSort}
                          />
                        ) : (
                          column.label
                        )}
                      </th>
                    ))}
                    <th role="columnheader" scope="col">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {query.data.map((n) => (
                    <tr
                      role="row"
                      key={n.id}
                      data-selected={selectedNodes.includes(n.id)}
                    >
                      <td
                        role="cell"
                        data-label="选择"
                        className="admin-card-select"
                      >
                        <input
                          type="checkbox"
                          aria-label={`选择节点 ${n.name}`}
                          checked={selectedNodes.includes(n.id)}
                          onChange={(event) =>
                            setSelectedNodes((values) =>
                              event.target.checked
                                ? [...values, n.id]
                                : values.filter((id) => id !== n.id),
                            )
                          }
                        />
                      </td>
                      <td role="cell" data-label="节点ID">
                        <div className="admin-card-value">
                          <span className="admin-id">{n.id}</span>
                        </div>
                      </td>
                      <td role="cell" data-label="显隐">
                        <div className="admin-card-value">
                          <StatusSwitch
                            aria-label={`显示节点 ${n.name}`}
                            checked={!!n.show}
                            disabled={visibilityBusy !== null}
                            onChange={() => {
                              void visibility(n);
                            }}
                          />
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="节点"
                        className="admin-card-primary"
                      >
                        <div className="admin-card-value">
                          <div className="admin-node-title">
                            <span
                              className="admin-node-dot"
                              data-tone={status(n).tone}
                              title={status(n).label}
                            />
                            <strong className="table-main">{n.name}</strong>
                          </div>
                          <div className="table-secondary">
                            <Badge>
                              {n.type === "shadowsocks" &&
                              n.protocol_settings.cipher.startsWith("2022-")
                                ? "SS2022"
                                : n.type === "socks"
                                  ? "SOCKS5"
                                  : n.type === "http"
                                    ? n.protocol_settings.tls.enabled
                                      ? "HTTPS"
                                      : "HTTP"
                                    : n.type.toUpperCase()}
                              {n.protocol_settings.tls.reality_public_key
                                ? " / Reality"
                                : ""}
                            </Badge>
                            {n.parent_id ? ` · 父节点 #${n.parent_id}` : ""}
                          </div>
                          <div className="table-secondary">
                            {status(n).label}
                            {n.tags.length ? ` · ${n.tags.join(" / ")}` : ""}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="部署方式"
                        className="admin-card-grid"
                        hidden={hidden.includes("machine")}
                      >
                        <div className="admin-card-value">
                          <Badge>
                            {n.machine_id
                              ? (machines.data?.find(
                                  (m) => m.id === n.machine_id,
                                )?.name ?? `服务器 #${n.machine_id}`)
                              : "独立部署"}
                          </Badge>
                          <div className="table-secondary">
                            {n.machine_id
                              ? n.enabled
                                ? "已启用"
                                : "已停用"
                              : "未绑定服务器"}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="地址"
                        hidden={hidden.includes("host")}
                      >
                        <div className="admin-card-value">
                          <div className="mono">
                            {n.host.includes(":") ? `[${n.host}]` : n.host}:
                            {n.port}
                          </div>
                          <div className="table-secondary">
                            内部端口 {n.server_port}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="在线人数"
                        className="admin-card-grid"
                        hidden={hidden.includes("online")}
                      >
                        <div className="admin-card-value">{n.online}</div>
                      </td>
                      <td
                        role="cell"
                        data-label="倍率"
                        className="admin-card-grid"
                        hidden={hidden.includes("rate")}
                      >
                        <div className="admin-card-value">
                          <Badge>{n.rate_bps / 10000} x</Badge>
                          {!!n.rate_time_enable && (
                            <div className="table-secondary">UTC 时段倍率</div>
                          )}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="权限组"
                        className="admin-card-grid"
                        hidden={hidden.includes("group_ids")}
                      >
                        <div className="admin-card-value">
                          {n.group_ids.map((id) => (
                            <Badge key={id}>
                              {groups.data?.find((g) => g.id === id)?.name ??
                                `#${id}`}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="流量使用"
                        hidden={hidden.includes("traffic")}
                      >
                        <div
                          className="admin-card-value"
                          title={`上传 ${adminBytes(n.u)} · 下载 ${adminBytes(n.d)} · 上限 ${n.transfer_enable ? adminBytes(n.transfer_enable) : "不限"}`}
                        >
                          {adminBytes(n.u + n.d)}
                          {n.transfer_enable > 0 && (
                            <div
                              className="admin-table-progress"
                              data-exhausted={n.u >= n.transfer_enable - n.d}
                            >
                              <span
                                style={{
                                  width: `${Math.min(100, ((n.u + n.d) / n.transfer_enable) * 100)}%`,
                                }}
                              />
                            </div>
                          )}
                          <div className="table-secondary">
                            上限{" "}
                            {n.transfer_enable
                              ? adminBytes(n.transfer_enable)
                              : "不限"}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="操作"
                        className="admin-card-actions"
                      >
                        <RowActions label={`操作 ${n.name}`}>
                          <a
                            className="button button-secondary"
                            href={`/admin/node-telemetry?node_id=${n.parent_id ?? n.id}`}
                          >
                            监控
                          </a>
                          <Button
                            variant="secondary"
                            disabled={
                              !machines.data || !parents.data || !routes.data
                            }
                            onClick={() => setEdit(n)}
                          >
                            编辑
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() =>
                              setOperation({ action: "copy", nodes: [n] })
                            }
                          >
                            复制
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={n.parent_id !== null}
                            onClick={() =>
                              setOperation({
                                action: "resetTraffic",
                                nodes: [n],
                              })
                            }
                          >
                            重置流量
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() =>
                              setOperation({ action: "delete", nodes: [n] })
                            }
                          >
                            删除
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={n.parent_id !== null}
                            onClick={() => {
                              setRotate(n);
                              setToken("");
                              setError("");
                            }}
                          >
                            密钥
                          </Button>
                        </RowActions>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="还没有节点"
              description="添加节点并配置节点端接入信息，开始提供服务。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={(next) => {
              setPage(next);
              setSelectedNodes([]);
            }}
          />
        </QueryState>
      </Panel>
      <Panel title="节点端接入" className="section-gap">
        <div className="stack-sm">
          <p className="text-small muted">
            使用 API 域名与节点编号接入
            UniProxy。每个节点可生成独立密钥，未配置独立密钥时使用部署时设置的共享密钥。
          </p>
          <code>
            /api/v1/server/UniProxy/config?node_id=节点编号&amp;node_type=协议&amp;token=节点密钥
          </code>
          <p className="tiny muted">
            节点端需支持对应协议。在线统计使用节点上报的在线
            IP；请遵循系统设置下发的间隔，默认每 120 秒上报。
          </p>
        </div>
      </Panel>
      {edit !== undefined && (
        <ServerEditor
          node={edit}
          groups={groups}
          machines={machines.data ?? []}
          parents={parents.data ?? []}
          routes={routes.data ?? []}
          onClose={() => setEdit(undefined)}
          onSaved={reload}
        />
      )}{" "}
      {operation && (
        <NodeBulkOperation
          nodes={operation.nodes}
          action={operation.action}
          close={() => setOperation(null)}
          saved={reload}
        />
      )}
      {preview && (
        <Preview nodes={query.data ?? []} onClose={() => setPreview(false)} />
      )}{" "}
      {rotate && (
        <Modal
          title={`${rotate.name} · 节点密钥`}
          onClose={() => {
            if (!busy) setRotate(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            {token ? (
              <>
                <Alert kind="success">
                  新密钥已生成。请立即更新节点端配置。
                </Alert>
                <div className="subscription-link">
                  <input
                    readOnly
                    aria-label="新节点密钥"
                    value={token}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <CopyButton value={token} />
                </div>
                <p className="tiny muted">
                  此密钥只显示一次，关闭窗口后不能再次查看。
                </p>
              </>
            ) : (
              <>
                <p className="text-small">
                  生成独立密钥后，此节点只接受新密钥。请在操作后更新节点端配置，原密钥将失效。
                </p>
                <Button
                  loading={busy}
                  onClick={() => {
                    void rotateToken();
                  }}
                >
                  生成并轮换节点密钥
                </Button>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
