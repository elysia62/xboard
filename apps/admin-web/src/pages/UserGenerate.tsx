import { useRef, useState, type FormEvent } from "react";
import { ADMIN, type AdminPlan } from "@xboard/api-client";
import { Alert, Button, Field, Input, useQuery, messageOf } from "@xboard/ui";
import { EditorDialog } from "./EditorDialog";
import "./UserGenerate.css";

/** Both user exports can return a CSV download or a JSON error from the Worker. */
export async function submitUserFile(path: string, data: unknown) {
  const response = await fetch(ADMIN + path, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(result?.error?.message ?? "请求失败，请重试。");
  }
  if (response.headers.get("Content-Type")?.includes("text/csv")) {
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = "users_" + Date.now() + ".csv";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return false;
  }
  const result = await response.json();
  if (!result.data) throw new Error("无法读取用户操作结果");
  return result.data.replayed === true;
}

export function UserGenerate({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [prefix, setPrefix] = useState(""),
    [count, setCount] = useState("");
  const [expiry, setExpiry] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const requestId = useRef(crypto.randomUUID());
  const plans = useQuery<AdminPlan[]>(ADMIN + "/plan/fetch?all=1");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const expires = String(data.get("expire") ?? "");
    setBusy(true);
    setError("");
    try {
      const replayed = await submitUserFile("/user/generate", {
        request_id: requestId.current,
        email_prefix: prefix,
        email_suffix: data.get("domain"),
        password: String(data.get("password") || ""),
        generate_count: count ? Number(count) : null,
        expired_at: expires
          ? Math.floor(new Date(expires + "T00:00:00").getTime() / 1000)
          : null,
        plan_id: Number(data.get("plan")) || null,
        download_csv: !!count && data.has("download"),
      });
      onSaved(
        replayed
          ? "该请求已生成用户。初始凭据仅在首次提交时提供。"
          : "生成成功",
      );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <EditorDialog
      title="创建用户"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(event) => void submit(event)}
        onChange={() => {
          requestId.current = crypto.randomUUID();
        }}
      >
        <fieldset className="user-generate-fields" disabled={busy}>
          <div className="field">
            <label htmlFor="generate-domain">
              邮箱{" "}
              <span className="user-generate-required" aria-hidden="true">
                *
              </span>
            </label>
            <div className="user-generate-email">
              {!count && (
                <Input
                  aria-label="邮箱帐号"
                  placeholder="帐号(批量生成请留空)"
                  autoComplete="off"
                  value={prefix}
                  onChange={(event) => setPrefix(event.target.value)}
                  maxLength={64}
                />
              )}
              <span aria-hidden="true">@</span>
              <Input
                id="generate-domain"
                name="domain"
                aria-label="邮箱域"
                placeholder="域"
                required
                maxLength={63}
                autoComplete="off"
              />
            </div>
          </div>
          <Field label="密码">
            <Input
              type="password"
              name="password"
              autoComplete="new-password"
              placeholder="留空则密码与邮件相同"
              maxLength={128}
            />
          </Field>
          <div className="user-generate-plan">
            <div className="field">
              <label htmlFor="generate-expiry">到期时间</label>
              <div className="user-generate-date" data-empty={!expiry}>
                <Input
                  id="generate-expiry"
                  type="date"
                  name="expire"
                  value={expiry}
                  onChange={(event) => setExpiry(event.target.value)}
                />
                {!expiry && (
                  <span aria-hidden="true">
                    请选择用户到期日期，留空为长期有效
                  </span>
                )}
              </div>
            </div>
            <Field label="订阅计划">
              <select name="plan" defaultValue="">
                <option value="">无</option>
                {plans.data?.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {plans.error && <Alert>{messageOf(plans.error)}</Alert>}
          {!prefix && (
            <Field label="生成数量">
              <Input
                type="number"
                min={1}
                max={500}
                placeholder="如果为批量生产请输入生成数量"
                value={count}
                onChange={(event) => setCount(event.target.value)}
              />
            </Field>
          )}
          {count && (
            <label className="checkbox user-generate-download">
              <input type="checkbox" name="download" />
              导出为 CSV 文件
            </label>
          )}
        </fieldset>
        {error && <Alert>{error}</Alert>}
        <div className="modal-actions">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={onClose}
          >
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
