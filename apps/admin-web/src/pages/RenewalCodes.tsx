import "./ResponsiveTable.css";
import { useState, type FormEvent } from "react";
import "./RenewalCodes.css";
import {
  api,
  ApiError,
  ADMIN,
  type AdminPlan,
  type RenewalCode,
  type RenewalCodeBatch,
  type RenewalUsage,
  type RenewalBatchSummary,
} from "@xboard/api-client";
import {
  useQuery,
  useRequestId,
  PageHeader,
  Panel,
  Field,
  Input,
  Button,
  Alert,
  QueryState,
  Empty,
  Pager,
  Badge,
  Modal,
  CopyButton,
  dateUtc,
  messageOf,
} from "@xboard/ui";

function utcInput(value: FormDataEntryValue | null) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const time = Date.parse(text + ":00Z") / 1000;
  if (!Number.isSafeInteger(time))
    throw new Error("请输入有效的 UTC 日期时间。");
  return time;
}
function downloadCodes(result: RenewalCodeBatch) {
  const content = result.codes.map((item) => item.code).join("\n") + "\n";
  const url = URL.createObjectURL(
    new Blob([content], { type: "text/plain;charset=utf-8" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "renewal-codes-" + result.batch_id + ".txt";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function GenerateCodes({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const plans = useQuery<AdminPlan[]>(ADMIN + "/plan/fetch?all=1"),
    requestId = useRequestId();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<RenewalCodeBatch | null>(null),
    [saved, setSaved] = useState(false),
    [attemptId, setAttemptId] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const maxUses = Number(form.get("max_uses")),
        perUser = Number(form.get("per_user_limit")),
        starts = utcInput(form.get("starts_at")),
        ends = utcInput(form.get("ends_at"));
      if (perUser > maxUses)
        throw new Error("每人使用上限不能超过每码总次数。");
      if (starts !== null && ends !== null && ends <= starts)
        throw new Error("截止时间必须晚于生效时间。");
      const payload = {
        name: String(form.get("name")).trim(),
        plan_id: Number(form.get("plan_id")),
        days: Number(form.get("days")),
        quantity: Number(form.get("quantity")),
        max_uses: maxUses,
        per_user_limit: perUser,
        bound_user_id: String(form.get("bound_user_id") ?? "").trim()
          ? Number(form.get("bound_user_id"))
          : null,
        starts_at: starts,
        ends_at: ends,
        reset_traffic: form.get("reset_traffic") === "on",
      };
      const id = requestId.forPayload(payload);
      setAttemptId(id);
      setResult(
        await api.post<RenewalCodeBatch>(ADMIN + "/gift-card/generate-codes", {
          ...payload,
          request_id: id,
        }),
      );
      onSaved();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!busy && (!result?.codes.length || saved)) onClose();
  };
  return (
    <Modal
      title={result ? "续费码生成结果" : "生成续费码"}
      wide
      onClose={close}
    >
      {result ? (
        <div className="stack">
          <p className="tiny muted break-word">批次编号 {result.batch_id}</p>
          <CopyButton value={result.batch_id} label="复制批次编号" />
          {result.replayed || !result.codes.length ? (
            <Alert>
              该批次已创建，服务器不会再次返回明文。请用批次编号筛选并停用该批次，再生成新批次；此处没有可恢复的续费码。
            </Alert>
          ) : (
            <>
              <Alert kind="info">
                生成了 {result.codes.length}{" "}
                个续费码。明文仅在本次结果展示，请立即复制或下载，关闭后无法重新查看。请通过你选择的私密方式交给用户。
              </Alert>
              <Field label="生成的续费码">
                <textarea
                  className="json-editor"
                  readOnly
                  value={result.codes.map((item) => item.code).join("\n")}
                  rows={Math.min(10, result.codes.length + 1)}
                  spellCheck={false}
                />
              </Field>
              <div className="row-wrap">
                <CopyButton
                  value={result.codes.map((item) => item.code).join("\n")}
                  label="复制全部续费码"
                />
                <Button
                  variant="secondary"
                  onClick={() => downloadCodes(result)}
                >
                  下载续费码
                </Button>
              </div>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={saved}
                  onChange={(event) => setSaved(event.target.checked)}
                />
                我已保存本批续费码，知道关闭后无法恢复明文
              </label>
            </>
          )}
          <Button disabled={!!result.codes.length && !saved} onClick={close}>
            完成并关闭
          </Button>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          {error && <Alert>{error}</Alert>}
          {attemptId && error && (
            <p className="tiny muted break-word">
              本次请求编号 {attemptId}
              。若结果未知，可保持表单不变重试；若返回已生成但无明文，请在列表按此批次编号核对并停用。
            </p>
          )}
          <QueryState
            loading={plans.loading}
            error={plans.error}
            retry={plans.reload}
          >
            {!plans.data?.length && (
              <Empty
                title="请先建立套餐"
                description="续费码必须绑定一个套餐，用户须已经被分配该套餐。"
              />
            )}
            <div
              className="form-grid"
              style={{
                gridTemplateColumns:
                  "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
              }}
            >
              <Field label="续费码名称">
                <Input
                  name="name"
                  minLength={1}
                  maxLength={100}
                  required
                  disabled={busy}
                  placeholder="例如：春季续费 30 天"
                />
              </Field>
              <Field
                label="适用套餐"
                hint="仅延长用户当前同套餐，不能用代码首次开通或切换套餐。"
              >
                <select
                  name="plan_id"
                  required
                  disabled={busy || !plans.data?.length}
                  defaultValue=""
                >
                  <option value="" disabled>
                    选择套餐
                  </option>
                  {plans.data?.map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="延长天数">
                <Input
                  name="days"
                  type="number"
                  min="1"
                  max="3650"
                  step="1"
                  defaultValue="30"
                  required
                  disabled={busy}
                />
              </Field>
              <Field label="生成数量">
                <Input
                  name="quantity"
                  type="number"
                  min="1"
                  max="100"
                  step="1"
                  defaultValue="1"
                  required
                  disabled={busy}
                />
              </Field>
              <Field label="每码总使用次数">
                <Input
                  name="max_uses"
                  type="number"
                  min="1"
                  max="10000"
                  step="1"
                  defaultValue="1"
                  required
                  disabled={busy}
                />
              </Field>
              <Field label="每人每码使用上限">
                <Input
                  name="per_user_limit"
                  type="number"
                  min="1"
                  max="10000"
                  step="1"
                  defaultValue="1"
                  required
                  disabled={busy}
                />
              </Field>
              <Field
                label="绑定用户编号（选填）"
                hint="留空可由符合套餐要求的用户兑换；填写后仅此用户可用。"
              >
                <Input
                  name="bound_user_id"
                  type="number"
                  min="1"
                  max="2147483647"
                  step="1"
                  disabled={busy}
                />
              </Field>
              <Field label="开始时间（UTC，选填）">
                <Input name="starts_at" type="datetime-local" disabled={busy} />
              </Field>
              <Field
                label="截止时间（UTC，选填）"
                hint="留空表示续费码没有截止日期。"
              >
                <Input name="ends_at" type="datetime-local" disabled={busy} />
              </Field>
            </div>
            <label className="checkbox">
              <input type="checkbox" name="reset_traffic" disabled={busy} />
              有效套餐兑换时也清零已用流量
            </label>
            <p className="tiny muted">
              套餐已到期时，重新开通会自动清零用量并重启流量周期。有效套餐默认保留用量、自定义额度、权限组与使用限制。生成代码不预占套餐名额，兑换时检查容量。
            </p>
            <div className="modal-actions">
              <Button variant="secondary" disabled={busy} onClick={onClose}>
                取消
              </Button>
              <Button
                type="submit"
                loading={busy}
                disabled={!plans.data?.length}
              >
                生成续费码
              </Button>
            </div>
          </QueryState>
        </form>
      )}
    </Modal>
  );
}

function UsageRecords({
  code,
  onClose,
}: {
  code: RenewalCode | null;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1),
    query = useQuery<RenewalUsage[]>(
      ADMIN +
        "/gift-card/usages?page=" +
        page +
        (code ? "&code_id=" + code.id : ""),
    );
  return (
    <Modal
      title={code ? "续费码使用记录" : "全部兑换记录"}
      wide
      onClose={onClose}
    >
      {code && (
        <p>
          {code.name} · <span className="mono">{code.code_hint}</span>
        </p>
      )}
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {query.data?.length ? (
          <div className="table-scroll section-gap">
            <table role="table" className="data-table admin-responsive-table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col">
                    用户
                  </th>
                  <th role="columnheader" scope="col">
                    套餐 / 天数
                  </th>
                  <th role="columnheader" scope="col">
                    续费后到期（UTC）
                  </th>
                  <th role="columnheader" scope="col">
                    流量处理
                  </th>
                  <th role="columnheader" scope="col">
                    兑换时间（UTC）
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {query.data.map((item) => (
                  <tr role="row" key={item.id}>
                    <td role="cell" data-label="用户">
                      <div className="admin-card-value">
                        {item.email}
                        <div className="table-secondary">
                          #{item.user_id} · {item.code_hint}
                        </div>
                      </div>
                    </td>
                    <td role="cell" data-label="套餐 / 天数">
                      <div className="admin-card-value">
                        {item.plan_name}
                        <div className="table-secondary">
                          延长 {item.days} 天
                        </div>
                      </div>
                    </td>
                    <td role="cell" data-label="续费后到期（UTC）">
                      <div className="admin-card-value">
                        {dateUtc(item.new_expired_at)}
                      </div>
                    </td>
                    <td role="cell" data-label="流量处理">
                      <div className="admin-card-value">
                        {item.reset_traffic ? "已清零" : "保留用量"}
                      </div>
                    </td>
                    <td role="cell" data-label="兑换时间（UTC）">
                      <div className="admin-card-value">
                        {dateUtc(item.created_at)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title="暂无兑换记录"
            description="用户成功兑换后会显示在这里。"
          />
        )}
        <Pager page={page} count={query.data?.length ?? 0} onChange={setPage} />
      </QueryState>
    </Modal>
  );
}

function BatchRecords({
  onSelect,
  onClose,
}: {
  onSelect: (batch: string) => void;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1),
    query = useQuery<RenewalBatchSummary[]>(
      ADMIN + "/gift-card/batches?page=" + page,
    );
  return (
    <Modal title="生成批次" wide onClose={onClose}>
      <p className="muted text-small">
        生成响应丢失时，可在此查找刚创建的批次。无法恢复明文的批次应先停用，再生成新批次。
      </p>
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {query.data?.length ? (
          <div className="table-scroll section-gap">
            <table role="table" className="data-table admin-responsive-table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col">
                    批次名称
                  </th>
                  <th role="columnheader" scope="col">
                    数量 / 可用
                  </th>
                  <th role="columnheader" scope="col">
                    已兑换
                  </th>
                  <th role="columnheader" scope="col">
                    创建时间（UTC）
                  </th>
                  <th role="columnheader" scope="col">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {query.data.map((batch) => (
                  <tr role="row" key={batch.batch_id}>
                    <td role="cell" data-label="批次名称">
                      <div className="admin-card-value">
                        <strong>{batch.name}</strong>
                        <div className="table-secondary break-word">
                          {batch.batch_id}
                        </div>
                        <div className="table-secondary">
                          管理员 #{batch.actor_id}
                        </div>
                      </div>
                    </td>
                    <td role="cell" data-label="数量 / 可用">
                      <div className="admin-card-value">
                        {batch.quantity} / {batch.enabled_count}
                      </div>
                    </td>
                    <td role="cell" data-label="已兑换">
                      <div className="admin-card-value">{batch.used_count}</div>
                    </td>
                    <td role="cell" data-label="创建时间（UTC）">
                      <div className="admin-card-value">
                        {dateUtc(batch.created_at)}
                      </div>
                    </td>
                    <td
                      role="cell"
                      data-label="操作"
                      className="admin-card-actions"
                    >
                      <Button
                        variant="secondary"
                        onClick={() => onSelect(batch.batch_id)}
                      >
                        查看此批次
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="暂无生成批次" />
        )}
        <Pager page={page} count={query.data?.length ?? 0} onChange={setPage} />
      </QueryState>
    </Modal>
  );
}

export function RenewalCodesPage() {
  const [page, setPage] = useState(1),
    [batch, setBatch] = useState(""),
    [filter, setFilter] = useState(""),
    [generate, setGenerate] = useState(false),
    [usages, setUsages] = useState<RenewalCode | null | undefined>(undefined),
    [toggle, setToggle] = useState<RenewalCode | null>(null),
    [disableBatch, setDisableBatch] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [batches, setBatches] = useState(false);
  const query = useQuery<RenewalCode[]>(
    ADMIN +
      "/gift-card/codes?page=" +
      page +
      (filter ? "&batch_id=" + encodeURIComponent(filter) : ""),
  );
  const applyChange = async () => {
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      if (toggle)
        await api.post(ADMIN + "/gift-card/toggle-code", {
          id: toggle.id,
          enabled: !toggle.enabled,
          revision: toggle.revision,
        });
      else
        await api.post(ADMIN + "/gift-card/disable-batch", {
          batch_id: filter,
        });
      setSuccess(
        toggle
          ? "续费码状态已更新。"
          : "该批次已停用，已完成的续费权益保持有效。",
      );
      setToggle(null);
      setDisableBatch(false);
      query.reload();
    } catch (error) {
      setError(messageOf(error));
      query.reload();
      if (error instanceof ApiError && error.status === 409) setToggle(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="renewal-codes-page">
      <PageHeader
        title="续费码管理"
        description="为已分配套餐的用户生成续费码，核对使用次数与兑换记录。"
        action={
          <div className="row-wrap">
            <Button variant="secondary" onClick={() => setBatches(true)}>
              生成批次
            </Button>
            <Button variant="secondary" onClick={() => setUsages(null)}>
              全部兑换记录
            </Button>
            <Button onClick={() => setGenerate(true)}>生成续费码</Button>
          </div>
        }
      />
      {success && (
        <div className="section-gap">
          <Alert kind="success">{success}</Alert>
        </div>
      )}
      {error && !toggle && !disableBatch && <Alert>{error}</Alert>}
      <Panel className="admin-list-panel">
        <form
          className="filter-bar"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter(batch.trim());
            setPage(1);
            setError("");
          }}
        >
          <Input
            aria-label="批次编号筛选"
            value={batch}
            onChange={(event) => setBatch(event.target.value)}
            maxLength={36}
            placeholder="按完整批次编号筛选"
          />
          <Button type="submit" variant="secondary">
            筛选批次
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setFilter("");
              setBatch("");
              setPage(1);
              query.reload();
            }}
          >
            全部续费码
          </Button>
          {filter && (
            <Button
              variant="danger"
              onClick={() => {
                setDisableBatch(true);
                setError("");
              }}
            >
              停用此批次
            </Button>
          )}
        </form>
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
                      名称 / 标识
                    </th>
                    <th role="columnheader" scope="col">
                      套餐 / 期限
                    </th>
                    <th role="columnheader" scope="col">
                      使用次数
                    </th>
                    <th role="columnheader" scope="col">
                      适用范围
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
                  {query.data.map((item) => (
                    <tr role="row" key={item.id}>
                      <td role="cell" data-label="名称 / 标识">
                        <div className="admin-card-value">
                          <strong className="table-main">{item.name}</strong>
                          <div className="table-secondary mono">
                            {item.code_hint}
                          </div>
                          <details className="tiny muted">
                            <summary>批次编号</summary>
                            <span className="break-word">{item.batch_id}</span>
                            <CopyButton
                              value={item.batch_id}
                              label="复制批次编号"
                            />
                          </details>
                        </div>
                      </td>
                      <td role="cell" data-label="套餐 / 期限">
                        <div className="admin-card-value">
                          {item.plan_name}
                          <div className="table-secondary">
                            延长 {item.days} 天 ·{" "}
                            {item.reset_traffic ? "重置用量" : "保留用量"}
                          </div>
                        </div>
                      </td>
                      <td role="cell" data-label="使用次数">
                        <div className="admin-card-value">
                          {item.used_count} / {item.max_uses}
                          <div className="table-secondary">
                            每人最多 {item.per_user_limit} 次
                          </div>
                        </div>
                      </td>
                      <td role="cell" data-label="适用范围">
                        <div className="admin-card-value">
                          {item.bound_user_id
                            ? `用户 #${item.bound_user_id}`
                            : "同套餐用户"}
                          <div className="table-secondary">
                            起：
                            {item.starts_at ? dateUtc(item.starts_at) : "立即"}
                          </div>
                          <div className="table-secondary">
                            止：{item.ends_at ? dateUtc(item.ends_at) : "不限"}
                          </div>
                        </div>
                      </td>
                      <td role="cell" data-label="状态">
                        <div className="admin-card-value">
                          <Badge
                            tone={
                              !item.enabled
                                ? "neutral"
                                : item.used_count >= item.max_uses ||
                                    (!!item.ends_at &&
                                      item.ends_at <= Date.now() / 1000)
                                  ? "amber"
                                  : "green"
                            }
                          >
                            {!item.enabled
                              ? "已停用"
                              : item.used_count >= item.max_uses
                                ? "已用完"
                                : item.ends_at &&
                                    item.ends_at <= Date.now() / 1000
                                  ? "已过期"
                                  : item.starts_at &&
                                      item.starts_at > Date.now() / 1000
                                    ? "待生效"
                                    : "可使用"}
                          </Badge>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="操作"
                        className="admin-card-actions"
                      >
                        <div className="table-actions">
                          <Button
                            variant="secondary"
                            onClick={() => setUsages(item)}
                          >
                            使用记录
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setToggle(item);
                              setError("");
                            }}
                          >
                            {item.enabled ? "停用" : "启用"}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title={filter ? "该批次暂无续费码" : "还没有续费码"}
              description="先为用户分配套餐，再生成相同套餐的续费码。生成结果仅展示一次明文。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {generate && (
        <GenerateCodes
          onClose={() => setGenerate(false)}
          onSaved={() => {
            setPage(1);
            query.reload();
          }}
        />
      )}
      {batches && (
        <BatchRecords
          onClose={() => setBatches(false)}
          onSelect={(id) => {
            setBatch(id);
            setFilter(id);
            setPage(1);
            setBatches(false);
          }}
        />
      )}
      {usages !== undefined && (
        <UsageRecords code={usages} onClose={() => setUsages(undefined)} />
      )}
      {(toggle || disableBatch) && (
        <Modal
          title={
            toggle
              ? toggle.enabled
                ? "停用续费码"
                : "启用续费码"
              : "停用整个批次"
          }
          onClose={() => {
            if (!busy) {
              setToggle(null);
              setDisableBatch(false);
              setError("");
            }
          }}
        >
          <div className="stack">
            {error && <Alert>{error}</Alert>}
            <p>
              {toggle
                ? `${toggle.name} · ${toggle.code_hint}`
                : `批次 ${filter}`}
            </p>
            <p className="muted text-small">
              停用后不能再兑换，已兑换的套餐权益不会被撤销。启用后仍受有效期、使用次数和绑定用户限制。
            </p>
            <Button
              loading={busy}
              variant={toggle && !toggle.enabled ? "primary" : "danger"}
              onClick={() => {
                void applyChange();
              }}
            >
              {toggle
                ? toggle.enabled
                  ? "确认停用"
                  : "确认启用"
                : "确认停用此批次"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
