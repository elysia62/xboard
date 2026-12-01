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
            选定节点将从订阅和节点接入中移除，流量、上报与审计历史会保留。删除父节点时必须同时选中所有子节点；任何版本冲突都会阻止整批删除。
          </Alert>
        ) : action === "copy" ? (
          <Alert kind="info">
            复制为独立节点，默认停用并隐藏，不继承机器或父节点绑定。会重新生成接入密钥及
            Reality / SS2022
            密钥；启用前请修改地址、检查配置并重新生成接入密钥。
          </Alert>
        ) : action === "resetTraffic" ? (
          <Alert kind="info">
            将独立节点的累计原始上传和下载清零，从本次操作开始重新累计。用户已用额度、每日统计和报告去重记录会保留；线路别名请到父节点操作。
          </Alert>
        ) : (
          <p>
            将修改以下节点。若其他管理员已编辑其中任一节点，整批操作都会被阻止，请关闭窗口刷新后核对。
          </p>
        )}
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
