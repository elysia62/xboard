import { useState, type FormEvent } from "react";
import { api, ADMIN, type AdminNode } from "@xboard/api-client";
import {
  Alert,
  Button,
  Field,
  Input,
  Modal,
  messageOf,
  useRequestId,
  bytes,
} from "@xboard/ui";

export type NodeAction =
  | "enable"
  | "disable"
  | "show"
  | "hide"
  | "sort"
  | "delete"
  | "copy"
  | "resetTraffic";
export const nodeActionNames: Record<NodeAction, string> = {
  enable: "启用",
  disable: "停用",
  show: "显示",
  hide: "隐藏",
  sort: "排序",
  delete: "删除",
  copy: "复制",
  resetTraffic: "重置流量",
};
export function NodeBulkOperation({
  nodes,
  action,
  close,
  saved,
}: {
  nodes: AdminNode[];
  action: NodeAction;
  close: () => void;
  saved: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRequestId();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const targets = nodes.map((node) => ({
      id: node.id,
      revision: node.revision,
      ...(action === "resetTraffic"
        ? { traffic_revision: node.traffic_revision }
        : {}),
      ...(action === "sort"
        ? { sort: Number(form.get("sort_" + node.id)) }
        : {}),
    }));
    const draft =
      action === "copy"
        ? {
            id: nodes[0]!.id,
            revision: nodes[0]!.revision,
            name: String(form.get("name")),
          }
        : {
            nodes: targets,
            ...(action === "enable" || action === "disable"
              ? { enabled: action === "enable" }
              : {}),
            ...(action === "show" || action === "hide"
              ? { show: action === "show" }
              : {}),
          };
    setBusy(true);
    setError("");
    try {
      await api.post(
        ADMIN +
          "/server/manage/" +
          (action === "copy"
            ? "copy"
            : action === "delete"
              ? "batchDelete"
              : action === "resetTraffic"
                ? "batchResetTraffic"
                : "batchUpdate"),
        { ...draft, request_id: request.forPayload(draft) },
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
    <Modal
      title={`${nodeActionNames[action]}${action === "copy" ? "节点" : ` ${nodes.length} 个节点`}`}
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
        {action === "delete" ? (
          <Alert>
            确定要删除选中的 {nodes.length}{" "}
            个节点吗？此操作不可恢复。删除父节点时请同时选中其子节点。
          </Alert>
        ) : action === "copy" ? (
          <Alert kind="info">
            新节点默认停用并隐藏。启用前请更新连接地址和接入密钥。
          </Alert>
        ) : action === "resetTraffic" ? (
          <Alert kind="info">
            将选中节点的累计流量清零。子节点请在父节点上操作。
          </Alert>
        ) : null}
        {nodes.map((node) => (
          <div key={node.id}>
            {action === "sort" ? (
              <Field label={node.name + " · 排序权重"}>
                <Input
                  name={"sort_" + node.id}
                  type="number"
                  min={0}
                  max={2147483647}
                  required
                  defaultValue={node.sort}
                />
              </Field>
            ) : (
              <p>
                #{node.id} · {node.name}
                {action === "resetTraffic"
                  ? ` · 上传 ${bytes(node.u)} / 下载 ${bytes(node.d)}`
                  : ""}
              </p>
            )}
          </div>
        ))}
        {action === "copy" && (
          <Field label="新节点名称">
            <Input
              name="name"
              required
              maxLength={100}
              defaultValue={(nodes[0]!.name + " · 副本").slice(0, 100)}
            />
          </Field>
        )}
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button type="submit" loading={busy}>
            确认{nodeActionNames[action]}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
