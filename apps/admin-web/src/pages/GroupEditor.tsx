import { useId, useState, type FormEvent } from "react";
import { api, ADMIN, ApiError, type Group } from "@xboard/api-client";
import { serverGroupName } from "@xboard/contracts";
import { Alert, Button, Field, Input, Modal, messageOf } from "@xboard/ui";
import "./Groups.css";

export function GroupEditor({
  group,
  onClose,
  reloadGroups,
  onSaved,
}: {
  group?: Group | null;
  onClose: () => void;
  reloadGroups: () => void;
  onSaved: (name: string) => void;
}) {
  const [name, setName] = useState(group?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const validation = serverGroupName.safeParse(name);
  const nameError =
    changed && !validation.success ? validation.error.issues[0]?.message : "";
  const nameErrorId = useId();
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!validation.success || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/server/group/save", {
        ...(group ? { id: group.id, previous_name: group.name } : {}),
        name: validation.data,
      });
      reloadGroups();
      onSaved(validation.data);
      onClose();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        reloadGroups();
        setError(
          error.code === "group_conflict"
            ? messageOf(error)
            : "同名权限组已存在。可取消并选择已有权限组，或修改名称后重试。",
        );
      } else {
        setError(messageOf(error));
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={group ? "编辑权限组" : "创建权限组"}
      className="group-editor-dialog"
      description={
        group
          ? "修改权限组信息，更新后会立即生效。"
          : "创建新的权限组，可以为不同的用户分配不同的权限。"
      }
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          void save(event);
        }}
      >
        <div className="group-editor-body">
          {error && <Alert>{error}</Alert>}
          <Field
            label="组名称"
            hint="权限组名称用于标识不同的用户组，建议使用有意义的名称。"
          >
            <Input
              name="name"
              required
              value={name}
              disabled={busy}
              placeholder="请输入权限组名称"
              aria-invalid={!!nameError}
              aria-errormessage={nameError ? nameErrorId : undefined}
              onChange={(event) => {
                setChanged(true);
                setName(event.target.value);
                setError("");
              }}
            />
          </Field>
          {nameError && (
            <p className="group-name-error" id={nameErrorId} role="alert">
              {nameError}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" loading={busy} disabled={!validation.success}>
            {group ? "更新" : "创建权限组"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
