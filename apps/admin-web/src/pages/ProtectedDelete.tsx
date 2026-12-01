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
  const request = useRequestId(),
    noun = kind === "plan" ? "套餐" : "权限分组";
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
      title={`删除${noun}`}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="stack">
        {error && <Alert>{error}</Alert>}
        <p>确认删除「{item.name}」？</p>
        <Alert kind="info">
          有用户权益、节点、续费码或历史操作记录引用的{noun}
          无法删除。操作不会撤销用户权益，也不会清理历史记录。
        </Alert>
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={close}>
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
  );
}
