import { useState, type FormEvent } from "react";
import { api, ADMIN, type AdminUser } from "@xboard/api-client";
import { Alert, Button, Field, Input, messageOf } from "@xboard/ui";
import { EditorDialog } from "./EditorDialog";

export function UserPassword({
  user,
  onClose,
  onSaved,
}: {
  user: AdminUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== form.get("confirm_password")) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/user/resetPassword", { id: user.id, password });
      onSaved();
      onClose();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <EditorDialog
      compact
      title="重置密码"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          void save(event);
        }}
      >
        <p>
          为 {user.email} 设置新的登录密码，保存后该用户的所有登录会话将退出。
        </p>
        {error && <Alert>{error}</Alert>}
        <Field
          label="新密码"
          hint="至少 12 个字符，UTF-8 编码不超过 128 字节。"
        >
          <Input
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
            disabled={busy}
          />
        </Field>
        <Field label="确认新密码">
          <Input
            name="confirm_password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
            disabled={busy}
          />
        </Field>
        <div className="modal-actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button type="submit" loading={busy}>
            重置密码
          </Button>
        </div>
      </form>
    </EditorDialog>
  );
}
