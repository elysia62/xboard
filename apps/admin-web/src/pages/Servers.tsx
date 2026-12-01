import "./ResponsiveTable.css";
import { RowActions } from "./RowActions";
import { useEffect, useRef, useState, type FormEvent } from "react";
import "./Servers.css";
import { NodeOperationFields } from "./NodeOperationFields";
import { NodeConfigFields } from "./NodeConfigFields";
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
  date,
  bytes,
} from "@xboard/ui";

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
  groups: Group[];
  machines: Machine[];
  parents: AdminNode[];
  routes: NodeRoute[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const request = useRequestId();
  const [parentId, setParentId] = useState<number | null>(
      node?.parent_id ?? null,
    ),
    [routeIds, setRouteIds] = useState<number[]>(node?.route_ids ?? []),
    [rateEnabled, setRateEnabled] = useState(!!node?.rate_time_enable),
    [ranges, setRanges] = useState<RateTimeRange[]>(
      node?.rate_time_ranges ?? [],
    );
  const parent = parents.find((item) => item.id === parentId);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [type, setType] = useState<AdminNode["type"]>(node?.type ?? "vless"),
    [selected, setSelected] = useState<number[]>(
      node?.group_ids ?? (groups[0] ? [groups[0].id] : []),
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
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const value = serverInput.parse({
        ...(node ? { id: node.id, revision: node.revision } : {}),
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
        tags: String(form.get("tags"))
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        rate_bps:
          parent?.rate_bps ?? Math.round(Number(form.get("rate")) * 10000),
        transfer_enable:
          parent?.transfer_enable ?? Number(form.get("transfer_enable")),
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
  return (
    <Modal
      title={node ? "编辑节点" : "创建节点"}
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          void save(e);
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Field
          label="父节点 / 线路别名"
          hint="独立节点负责鉴权与流量上报。子节点共享父节点协议、权限组、路由、倍率、流量上限和监控，只自定义客户端入口与显示信息。最多 100 个子节点；已有上报记录不能更换父子关系。"
        >
          <select
            aria-label="父节点 / 线路别名"
            value={parentId ?? ""}
            disabled={busy || protocolLocked || nodeConfigLocked}
            onChange={(event) =>
              setParentId(
                event.target.value ? Number(event.target.value) : null,
              )
            }
          >
            <option value="">独立节点</option>
            {parents
              .filter((item) => item.parent_id === null && item.id !== node?.id)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · #{item.id}
                </option>
              ))}
          </select>
        </Field>
        {parentId !== null && (
          <Alert kind="info">
            此线路的服务端配置继承父节点 #{parentId}
            ；父节点停用时，子节点也不会出现在订阅中。节点端请接入父节点编号。
          </Alert>
        )}
        <div className="form-grid">
          <Field label="节点名称">
            <Input
              name="name"
              required
              maxLength={100}
              defaultValue={node?.name ?? ""}
              placeholder="例如：香港 · 标准 01"
            />
          </Field>
          <Field
            label="协议"
            hint="切换协议会调整 TLS 和传输方式，并清除不适用的密钥、混淆与协议专属参数。"
          >
            <select
              name="type"
              disabled={busy || protocolLocked || nodeConfigLocked || !!parent}
              value={parent?.type ?? type}
              onChange={(event) =>
                changeType(event.target.value as AdminNode["type"])
              }
            >
              {protocol.options.map((p) => (
                <option key={p} value={p}>
                  {p === "socks"
                    ? "SOCKS5"
                    : p === "http"
                      ? "HTTP / HTTPS"
                      : p.toUpperCase()}
                </option>
              ))}
            </select>
          </Field>
          <Field label="连接地址">
            <Input
              name="host"
              required
              defaultValue={node?.host ?? ""}
              placeholder="node.example.com"
              maxLength={253}
            />
          </Field>
          <Field label="客户端端口">
            <Input
              name="port"
              type="number"
              min="1"
              max="65535"
              required
              defaultValue={node?.port ?? 443}
            />
          </Field>
          <Field label="节点监听端口">
            <Input
              name="server_port"
              disabled={!!parent}
              type="number"
              min="1"
              max="65535"
              required
              key={parent?.id ?? "independent"}
              defaultValue={parent?.server_port ?? node?.server_port ?? 443}
            />
          </Field>
          <Field
            label="节点流量上限（字节）"
            hint="0 表示不限。按累计原始上传与下载计算，达到上限后从用户订阅移除；提高上限或重置节点流量后恢复。已下载配置仍需节点端控制。"
          >
            <Input
              name="transfer_enable"
              disabled={!!parent}
              type="number"
              min="0"
              max={Number.MAX_SAFE_INTEGER}
              step="1"
              required
              key={parent?.id ?? "independent"}
              defaultValue={
                parent?.transfer_enable ?? node?.transfer_enable ?? 0
              }
            />
          </Field>
          <Field label="流量倍率">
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
                parent
                  ? parent.rate_bps / 10000
                  : node
                    ? node.rate_bps / 10000
                    : 1
              }
            />
          </Field>
          <Field label="标签" hint="多个标签用英文逗号分隔。">
            <Input
              name="tags"
              defaultValue={node?.tags.join(",") ?? ""}
              placeholder="香港,高速"
              maxLength={600}
            />
          </Field>
          <Field
            label="所属机器"
            hint="机器 token 可管理关联节点。独立节点密钥仍然可用；停用机器仅撤销机器模式访问。"
          >
            <select
              name="machine_id"
              disabled={!!parent}
              defaultValue={node?.machine_id ?? ""}
            >
              <option value="">不绑定机器</option>
              {machines.map((machine) => (
                <option key={machine.id} value={machine.id}>
                  {machine.name}
                  {machine.is_active ? "" : "（已停用）"}
                </option>
              ))}
            </select>
          </Field>
          <Field label="排序权重">
            <Input
              name="sort"
              type="number"
              min="0"
              step="1"
              required
              defaultValue={node?.sort ?? 0}
            />
          </Field>
          <div className="span-2">
            <div className="field">
              <span>允许访问的权限分组</span>
              <div className="row-wrap">
                {groups.map((g) => (
                  <label className="checkbox" key={g.id}>
                    <input
                      type="checkbox"
                      disabled={!!parent}
                      checked={(parent?.group_ids ?? selected).includes(g.id)}
                      onChange={(e) =>
                        setSelected((v) =>
                          e.target.checked
                            ? [...v, g.id]
                            : v.filter((n) => n !== g.id),
                        )
                      }
                    />
                    {g.name}
                  </label>
                ))}
              </div>
            </div>
          </div>
          <div className="row-wrap span-2">
            <label className="checkbox">
              <input
                type="checkbox"
                name="enabled"
                defaultChecked={node ? !!node.enabled : true}
              />
              启用节点
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                name="show"
                defaultChecked={node ? !!node.show : true}
              />
              在订阅中显示
            </label>
          </div>
          <div className="span-2">
            {parent ? (
              <p className="muted">
                协议配置继承自「{parent.name}」（{parent.type.toUpperCase()}
                ）。请编辑父节点修改。
              </p>
            ) : (
              <ProtocolEditor
                key={type}
                type={type}
                value={settings}
                onChange={setSettings}
                disabled={busy || nodeConfigLocked}
                onLock={setProtocolLocked}
              />
            )}
          </div>
          {!parent && (
            <div className="span-2">
              <NodeConfigFields
                value={settings.node}
                onChange={(node) => setSettings({ ...settings, node })}
                disabled={busy || protocolLocked}
                onEditing={setNodeConfigLocked}
              />
            </div>
          )}
          <div className="span-2">
            <NodeOperationFields
              routes={routes}
              selected={parent?.route_ids ?? routeIds}
              onRoutes={setRouteIds}
              enabled={parent ? !!parent.rate_time_enable : rateEnabled}
              onEnabled={setRateEnabled}
              ranges={parent?.rate_time_ranges ?? ranges}
              onRanges={setRanges}
              disabled={busy || !!parent}
            />
          </div>
        </div>
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            loading={busy}
            disabled={protocolLocked || nodeConfigLocked}
          >
            保存节点
          </Button>
        </div>
      </form>
    </Modal>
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
  const [page, setPage] = useState(1),
    query = useQuery<AdminNode[]>(
      ADMIN + "/server/manage/getNodes?page=" + page,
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
          description="维护连接线路、权限与协议配置。"
          action={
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
                  !groups.data?.length ||
                  !machines.data ||
                  !parents.data ||
                  !routes.data
                }
                onClick={() => setEdit(null)}
              >
                <Icon name="plus" size={16} />
                创建节点
              </Button>
            </div>
          }
        />
      </div>
      {!groups.loading && !groups.data?.length && (
        <Alert kind="info">请先创建权限分组，再添加节点。</Alert>
      )}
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
      <Panel className="section-gap">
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
                    <th role="columnheader" scope="col">
                      节点
                    </th>
                    <th role="columnheader" scope="col">
                      协议 / 地址
                    </th>
                    <th role="columnheader" scope="col">
                      权限组
                    </th>
                    <th role="columnheader" scope="col">
                      倍率
                    </th>
                    <th role="columnheader" scope="col">
                      累计原始流量
                    </th>
                    <th role="columnheader" scope="col">
                      状态
                    </th>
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
                      <td
                        role="cell"
                        data-label="节点"
                        className="admin-card-primary"
                      >
                        <strong className="table-main">{n.name}</strong>
                        <div className="table-secondary">
                          #{n.id} ·{" "}
                          {n.parent_id ? `父节点 #${n.parent_id} · ` : ""}
                          {n.show ? "允许订阅显示" : "订阅隐藏"} ·{" "}
                          {n.tags.join(" / ") || "未设置标签"}
                          {n.machine_id
                            ? ` · 机器 ${machines.data?.find((m) => m.id === n.machine_id)?.name ?? "#" + n.machine_id}`
                            : ""}
                        </div>
                      </td>
                      <td role="cell" data-label="协议 / 地址">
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
                        <div className="table-secondary mono">
                          {n.host}:{n.port}
                        </div>
                      </td>
                      <td role="cell" data-label="权限组">
                        {n.group_ids
                          .map(
                            (id) =>
                              groups.data?.find((g) => g.id === id)?.name ??
                              "#" + id,
                          )
                          .join("、")}
                      </td>
                      <td role="cell" data-label="倍率">
                        {n.rate_bps / 10000}×
                        {n.rate_time_enable ? (
                          <div className="table-secondary">UTC 时段倍率</div>
                        ) : null}
                      </td>
                      <td role="cell" data-label="累计原始流量">
                        <div>上传 {bytes(n.u)}</div>
                        <div>下载 {bytes(n.d)}</div>
                        <div>
                          上限{" "}
                          {n.transfer_enable
                            ? bytes(n.transfer_enable)
                            : "不限"}
                        </div>
                        <div className="table-secondary">
                          {n.parent_id !== null
                            ? "共享父节点统计"
                            : n.traffic_reset_at
                              ? `重置于 ${date(n.traffic_reset_at, true)}`
                              : "自首次上报累计"}
                        </div>
                      </td>
                      <td role="cell" data-label="状态">
                        <Badge tone={status(n).tone}>{status(n).label}</Badge>
                        <div className="table-secondary">
                          {n.last_seen_at
                            ? date(n.last_seen_at, true)
                            : "尚未连接"}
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
          groups={groups.data ?? []}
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
