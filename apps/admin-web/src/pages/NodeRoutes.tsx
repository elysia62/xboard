import { EditorDialog } from "./EditorDialog";
import "./ResponsiveTable.css";
import { TableAction } from "./TableAction";
import { useState, type FormEvent } from "react";
import { api, ADMIN } from "@xboard/api-client";
import { nodeRouteInput, type NodeRoute } from "@xboard/contracts";
import {
  Alert,
  Badge,
  Button,
  Empty,
  Field,
  Input,
  Modal,
  PageHeader,
  Pager,
  Panel,
  QueryState,
  messageOf,
  useQuery,
  useRequestId,
} from "@xboard/ui";

const actions = { block: "阻断", direct: "直连", dns: "DNS", proxy: "代理" };
function RouteEditor({
  route,
  close,
  saved,
}: {
  route: NodeRoute | null;
  close: () => void;
  saved: () => void;
}) {
  const [action, setAction] = useState<NodeRoute["action"]>(
      route?.action ?? "block",
    ),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRequestId();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const draft = {
      ...(route ? { id: route.id, revision: route.revision } : {}),
      remarks: String(form.get("remarks")),
      match: String(form.get("match"))
        .split("\n")
        .map((v) => v.trim())
        .filter(Boolean),
      action,
      action_value:
        action === "dns" || action === "proxy"
          ? String(form.get("action_value")).trim()
          : null,
    };
    setBusy(true);
    setError("");
    try {
      await api.post(
        ADMIN + "/server/route/save",
        nodeRouteInput.parse({
          ...draft,
          request_id: request.forPayload(draft),
        }),
      );
      saved();
      close();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <EditorDialog
      title={route ? "编辑路由" : "创建路由"}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          void submit(e);
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Field label="备注">
          <Input
            name="remarks"
            required
            maxLength={200}
            defaultValue={route?.remarks ?? ""}
          />
        </Field>
        <Field
          label="匹配规则"
          hint="每行一条，最多 100 条。保留节点端支持的 Xboard / XrayR 匹配语法，例如 geosite:category-ads-all；请按实际节点内核确认规则。"
        >
          <textarea
            name="match"
            required
            rows={5}
            defaultValue={route?.match.join("\n") ?? ""}
          />
        </Field>
        <Field label="动作">
          <select
            value={action}
            onChange={(e) => setAction(e.target.value as NodeRoute["action"])}
          >
            {Object.entries(actions).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {(action === "dns" || action === "proxy") && (
          <Field
            label={action === "dns" ? "DNS服务器" : "转发标签 (Outbound Tag)"}
            hint="按节点端的 action_value 格式填写。面板会原样下发，不会请求此地址。"
          >
            <Input
              name="action_value"
              required
              maxLength={2000}
              defaultValue={route?.action_value ?? ""}
            />
          </Field>
        )}
        <Alert kind="info">
          保存后，绑定此规则的独立节点会在下一次拉取配置时收到更新。节点按绑定顺序处理规则，面板不会将不支持的规则转换为其他动作。
        </Alert>
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button type="submit" loading={busy}>
            提交
          </Button>
        </div>
      </form>
    </EditorDialog>
  );
}
export function NodeRoutesPage() {
  const [page, setPage] = useState(1),
    query = useQuery<NodeRoute[]>(ADMIN + "/server/route/fetch?page=" + page),
    [edit, setEdit] = useState<NodeRoute | null | undefined>(undefined),
    [drop, setDrop] = useState<NodeRoute | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRequestId();
  const remove = async () => {
    if (!drop) return;
    const payload = { id: drop.id, revision: drop.revision };
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/server/route/drop", {
        ...payload,
        request_id: request.forPayload(payload),
      });
      setDrop(null);
      query.reload();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="路由管理"
        description="管理所有路由组，包括添加、删除、编辑等操作。"
      />
      <div className="admin-list-toolbar">
        <Button variant="secondary" onClick={() => setEdit(null)}>
          添加路由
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
                      规则
                    </th>
                    <th role="columnheader" scope="col">
                      匹配条件
                    </th>
                    <th role="columnheader" scope="col">
                      动作
                    </th>
                    <th role="columnheader" scope="col">
                      绑定节点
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
                  {query.data.map((route) => (
                    <tr role="row" key={route.id}>
                      <td
                        role="cell"
                        data-label="规则"
                        className="admin-card-primary"
                      >
                        <div className="admin-card-value">
                          <strong>{route.remarks}</strong>
                          <div className="table-secondary">
                            #{route.id} · 版本 {route.revision}
                          </div>
                        </div>
                      </td>
                      <td role="cell" data-label="匹配规则">
                        <div className="admin-card-value">
                          {route.match.slice(0, 3).map((v) => (
                            <div key={v} className="mono text-small">
                              {v}
                            </div>
                          ))}
                          {route.match.length > 3 && (
                            <span className="tiny muted">
                              另有 {route.match.length - 3} 条
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="动作"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          <Badge>{actions[route.action]}</Badge>
                          <div className="table-secondary">
                            {route.action_value}
                          </div>
                        </div>
                      </td>
                      <td role="cell" data-label="绑定节点">
                        <div className="admin-card-value">
                          {route.nodes_count}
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
                            onClick={() => setEdit(route)}
                          />
                          <TableAction
                            icon="delete"
                            label="删除"
                            disabled={route.nodes_count > 0}
                            onClick={() => {
                              setDrop(route);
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
              title="还没有服务端路由"
              description="创建规则后，在独立节点中选择要下发的路由。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {edit !== undefined && (
        <RouteEditor
          route={edit}
          close={() => setEdit(undefined)}
          saved={query.reload}
        />
      )}
      {drop && (
        <Modal
          title="删除服务端路由"
          onClose={() => {
            if (!busy) setDrop(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>
              删除「{drop.remarks}
              」。如果有节点在此期间绑定了该规则，删除会被阻止。
            </p>
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setDrop(null)}
              >
                取消
              </Button>
              <Button
                loading={busy}
                onClick={() => {
                  void remove();
                }}
              >
                确认删除
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
