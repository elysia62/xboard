import { EditorDialog } from "./EditorDialog";
import "./ResponsiveTable.css";
import "./Groups.css";
import "./PlanEditor.css";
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

const actions = {
  block: "禁止访问",
  dns: "指定DNS服务器进行解析",
  direct: "直连",
  proxy: "转发",
};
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
            placeholder="请输入备注"
            required
            maxLength={200}
            defaultValue={route?.remarks ?? ""}
          />
        </Field>
        <Field label="匹配规则">
          <textarea
            name="match"
            placeholder={"example.com\n*.example.com"}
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
          >
            <Input
              name="action_value"
              placeholder={
                action === "dns" ? "请输入DNS服务器" : "请输入转发标签"
              }
              required
              maxLength={2000}
              defaultValue={route?.action_value ?? ""}
            />
          </Field>
        )}
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button type="submit" loading={busy}>
            确认
          </Button>
        </div>
      </form>
    </EditorDialog>
  );
}
export function NodeRoutesPage() {
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(""),
    query = useQuery<NodeRoute[]>(
      ADMIN +
        "/server/route/fetch?" +
        new URLSearchParams({ page: String(page), search }),
    ),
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
        <Input
          type="search"
          aria-label="搜索路由"
          placeholder="搜索路由..."
          maxLength={100}
          className="catalog-list-search"
          value={search}
          onChange={(event) => {
            setPage(1);
            setSearch(event.target.value);
          }}
        />
        {search && (
          <Button
            variant="ghost"
            onClick={() => {
              setSearch("");
              setPage(1);
            }}
          >
            重置
          </Button>
        )}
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
                      组ID
                    </th>
                    <th role="columnheader" scope="col">
                      备注
                    </th>
                    <th role="columnheader" scope="col">
                      动作值
                    </th>
                    <th role="columnheader" scope="col">
                      动作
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
                        data-label="组ID"
                        className="admin-card-primary"
                      >
                        {route.id}
                      </td>
                      <td role="cell" data-label="备注">
                        <strong>{route.remarks}</strong>
                        <div className="table-secondary">
                          匹配{route.match.length}条规则
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="动作值"
                        className="admin-card-grid"
                      >
                        {route.action === "dns"
                          ? "DNS: " + route.action_value
                          : route.action === "proxy"
                            ? "转发 (" + route.action_value + ")"
                            : route.action === "block"
                              ? "阻止访问"
                              : "直连"}
                      </td>
                      <td
                        role="cell"
                        data-label="动作"
                        className="admin-card-grid"
                      >
                        <Badge>{actions[route.action]}</Badge>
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
                            {...(route.nodes_count
                              ? {
                                  title: `已被 ${route.nodes_count} 个节点使用`,
                                }
                              : {})}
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
            <Empty title="暂无数据" />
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
          title="确认删除"
          className="group-delete-dialog"
          onClose={() => {
            if (!busy) setDrop(null);
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>此操作将永久删除该路由组，删除后无法恢复。确定要继续吗？</p>
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setDrop(null)}
              >
                取消
              </Button>
              <Button
                variant="danger"
                loading={busy}
                onClick={() => {
                  void remove();
                }}
              >
                删除
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
