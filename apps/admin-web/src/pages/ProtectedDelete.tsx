import { useState } from "react";
import { api, ADMIN } from "@xboard/api-client";
import { Alert, Button, Modal, messageOf, useRequestId } from "@xboard/ui";

export function ProtectedDelete({
  item,
  kind,
  close,
  saved,
}: {
  item: { id: number; name: string };
  kind: "plan" | "group";
  close: () => void;
  saved: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRequestId();
  const remove = async () => {
    const payload = { id: item.id, name: item.name };
    setBusy(true);
    setError("");
    try {
      await api.post(
        ADMIN + (kind === "plan" ? "/plan/drop" : "/server/group/drop"),
        { ...payload, request_id: request.forPayload(payload) },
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
      title="确认删除"
      className="group-delete-dialog"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        <p>
          {kind === "group"
            ? "此操作将永久删除该权限组，删除后无法恢复。确定要继续吗？"
            : "此操作将永久删除该订阅，删除后无法恢复。确定要继续吗？"}
        </p>
        <Alert kind="info">
          {kind === "group"
            ? `权限组「${item.name}」存在引用时无法删除。`
            : `套餐「${item.name}」存在引用时无法删除。`}
        </Alert>
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={close}>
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
  );
}
