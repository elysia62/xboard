import "./ResponsiveTable.css";
import { useState, type FormEvent } from "react";
import {
  api,
  ADMIN,
  ApiError,
  type AdminConfig,
  type AdminPlan,
  type AdminUser,
  type AdminUserDetail,
  type Group,
  type ResetPolicy,
  type UserServiceEvent,
  type UserServiceSnapshot,
  type UserServiceUpdate,
} from "@xboard/api-client";
import {
  Alert,
  Badge,
  Button,
  Empty,
  Field,
  Input,
  Modal,
  Pager,
  Panel,
  QueryState,
  bytes,
  dateUtc,
  messageOf,
  resetPolicyNames,
  resetPolicyDescriptions,
  useQuery,
  useRequestId,
} from "@xboard/ui";

type Draft = {
  planId: string;
  groupId: string;
  quotaGiB: string;
  expires: string;
  permanent: boolean;
  speed: string;
  devices: string;
  resetPolicy: ResetPolicy;
  resetUsage: boolean;
  note: string;
};
const toUtcInput = (seconds: number | null) =>
  seconds && Number.isFinite(seconds)
    ? new Date(seconds * 1000).toISOString().slice(0, 19)
    : "";
const fromUser = (user: AdminUserDetail): Draft => ({
  planId: user.plan_id === null ? "" : String(user.plan_id),
  groupId: user.group_id === null ? "" : String(user.group_id),
  quotaGiB: String(user.transfer_enable / 1024 ** 3),
  expires: toUtcInput(user.expired_at),
  permanent: user.plan_id !== null && user.expired_at === null,
  speed: String(user.speed_limit),
  devices: String(user.device_limit),
  resetPolicy: user.reset_traffic_method,
  resetUsage: false,
  note: "",
});
const expiry = (planId: number | null, seconds: number | null) =>
  planId === null
    ? "无套餐权益"
    : seconds === null
      ? "不限时"
      : dateUtc(seconds);
const integer = (value: string, max: number, label: string) => {
  const result = Number(value);
  if (
    !value.trim() ||
    !Number.isSafeInteger(result) ||
    result < 0 ||
    result > max
  )
    throw new Error(`${label}必须为 0 到 ${max} 之间的整数。`);
  return result;
};

export function UserService({
  user,
  onClose,
  onSaved,
}: {
  user: AdminUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const detail = useQuery<AdminUserDetail>(
    `${ADMIN}/user/detail?id=${user.id}`,
  );
  const plans = useQuery<AdminPlan[]>(ADMIN + "/plan/fetch?all=1");
  const groups = useQuery<Group[]>(ADMIN + "/server/group/fetch?all=1");
  const config = useQuery<AdminConfig>(ADMIN + "/config/fetch");
  const [page, setPage] = useState(1);
  const history = useQuery<UserServiceEvent[]>(
    `${ADMIN}/user/serviceHistory?id=${user.id}&page=${page}`,
  );
  const [busy, setBusy] = useState(false);
  const refresh = () => {
    detail.reload();
    history.reload();
  };
  return (
    <Modal
      title="用户权益管理"
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="stack">
        <div className="row-between">
          <p className="text-small">
            <strong>{user.email}</strong> · #{user.id}
          </p>
          <Button
            variant="secondary"
            disabled={busy}
            loading={detail.loading}
            onClick={refresh}
          >
            刷新当前权益
          </Button>
        </div>
        {detail.error && detail.data && <Alert>{detail.error}</Alert>}
        <QueryState
          loading={detail.loading && !detail.data}
          error={detail.data ? "" : detail.error}
          retry={detail.reload}
        >
          {detail.data && (
            <ServiceForm
              current={detail.data}
              currentLoading={detail.loading}
              currentError={detail.error}
              plans={plans.data ?? []}
              groups={groups.data ?? []}
              config={config.data}
              catalogError={plans.error || groups.error || config.error}
              catalogLoading={plans.loading || groups.loading || config.loading}
              refreshCatalog={() => {
                plans.reload();
                groups.reload();
                config.reload();
              }}
              refresh={detail.reload}
              onBusy={setBusy}
              onSaved={() => {
                onSaved();
                setPage(1);
                refresh();
              }}
            />
          )}
        </QueryState>
        <div className="divider" />
        <div className="row-between">
          <h3>权益调整历史</h3>
          <Button variant="ghost" onClick={history.reload}>
            刷新权益历史
          </Button>
        </div>
        <QueryState
          loading={history.loading}
          error={history.error}
          retry={history.reload}
        >
          {history.data?.length ? (
            history.data.map((event) => (
              <article className="history-message" key={event.id}>
                <header>
                  <strong>管理员 #{event.actor_id}</strong>
                  <time>{dateUtc(event.created_at)}</time>
                </header>
                <p>{event.note}</p>
                <details className="section-gap">
                  <summary>查看调整前后</summary>
                  <SnapshotComparison
                    before={event.before}
                    after={event.after}
                    plans={plans.data ?? []}
                    groups={groups.data ?? []}
                  />
                  <p className="tiny muted break-word">
                    请求编号 {event.request_id}
                  </p>
                </details>
              </article>
            ))
          ) : (
            <Empty
              title="暂无人工权益调整"
              description="每次人工赠送、调整或撤销权益都会记录操作人、原因和调整前后状态。"
            />
          )}
          <Pager
            page={page}
            count={history.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </div>
    </Modal>
  );
}

function ServiceForm({
  current,
  currentLoading,
  currentError,
  plans,
  groups,
  config,
  catalogError,
  catalogLoading,
  refreshCatalog,
  refresh,
  onBusy,
  onSaved,
}: {
  current: AdminUserDetail;
  currentLoading: boolean;
  currentError: string;
  plans: AdminPlan[];
  groups: Group[];
  config: AdminConfig | null;
  catalogError: string;
  catalogLoading: boolean;
  refreshCatalog: () => void;
  refresh: () => void;
  onBusy: (busy: boolean) => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => fromUser(current));
  const [baseVersion, setBaseVersion] = useState(current.config_version);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [success, setSuccess] = useState(false),
    [conflict, setConflict] = useState(false);
  const [review, setReview] = useState<Omit<
    UserServiceUpdate,
    "request_id"
  > | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const requestId = useRequestId();
  const selectedPlan = plans.find((plan) => String(plan.id) === draft.planId);
  const stale = conflict || current.config_version !== baseVersion;
  const locked = busy || !!review;
  const patch = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((previous) => ({ ...previous, [key]: value }));
  const applyDefaults = () => {
    if (
      !selectedPlan ||
      (selectedPlan.reset_traffic_method === "inherit" && !config)
    )
      return;
    setDraft((previous) => ({
      ...previous,
      groupId: String(selectedPlan.group_id),
      quotaGiB: String(selectedPlan.transfer_enable / 1024 ** 3),
      speed: String(selectedPlan.speed_limit),
      devices: String(selectedPlan.device_limit),
      resetPolicy: previous.permanent
        ? "never"
        : selectedPlan.reset_traffic_method === "inherit"
          ? config!.reset_traffic_method
          : selectedPlan.reset_traffic_method,
    }));
  };
  const prepare = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    try {
      if (stale || currentLoading || currentError)
        throw new Error("请先核对最新账户状态后再提交。");
      const note = draft.note.trim();
      if (note.length < 5 || note.length > 500)
        throw new Error("请填写 5 到 500 个字符的调整原因。");
      const planId = draft.planId ? Number(draft.planId) : null;
      if (planId !== null && !selectedPlan) throw new Error("请选择可用套餐。");
      const groupId = draft.groupId ? Number(draft.groupId) : null;
      if (
        planId !== null &&
        (groupId === null || !groups.some((item) => item.id === groupId))
      )
        throw new Error("请选择有效权限分组。");
      const quota = Math.round(Number(draft.quotaGiB) * 1024 ** 3);
      if (
        planId !== null &&
        (!draft.quotaGiB.trim() || !Number.isSafeInteger(quota) || quota < 0)
      )
        throw new Error("流量额度必须是有效的非负数，且不能超过安全整数范围。");
      let expires: number | null = 0;
      if (planId !== null) {
        expires = draft.permanent
          ? null
          : Math.floor(Date.parse(draft.expires + "Z") / 1000);
        if (
          expires !== null &&
          (!draft.expires || !Number.isSafeInteger(expires) || expires < 0)
        )
          throw new Error("请输入有效的 UTC 到期时间。");
      }
      const payload: Omit<UserServiceUpdate, "request_id"> = {
        id: current.id,
        config_version: baseVersion,
        note,
        plan_id: planId,
        group_id: planId === null ? null : groupId,
        transfer_enable: planId === null ? 0 : quota,
        expired_at: expires,
        speed_limit:
          planId === null ? 0 : integer(draft.speed, 100000, "速率上限"),
        device_limit:
          planId === null ? 0 : integer(draft.devices, 10000, "在线设备额度"),
        reset_traffic_method:
          planId === null || draft.permanent ? "never" : draft.resetPolicy,
        reset_usage: planId === null || draft.resetUsage,
      };
      setReview(payload);
      setConfirmed(false);
    } catch (e) {
      setError(messageOf(e));
    }
  };
  const save = async () => {
    if (!review || !confirmed) return;
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/user/update", {
        ...review,
        request_id: requestId.forPayload(review),
      });
      setSuccess(true);
      setReview(null);
      setConfirmed(false);
      setConflict(false);
      requestId.reset();
      onSaved();
    } catch (e) {
      setError(messageOf(e));
      if (e instanceof ApiError && e.status === 409) {
        setReview(null);
        setConfirmed(false);
        setConflict(true);
        refresh();
      }
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  return (
    <div className="stack">
      <Panel title="当前生效权益">
        <dl className="detail-list">
          <div>
            <dt>当前套餐 / 权限组</dt>
            <dd>
              {plans.find((value) => value.id === current.plan_id)?.name ??
                (current.plan_id === null
                  ? "无套餐"
                  : `套餐 #${current.plan_id}`)}{" "}
              /{" "}
              {groups.find((value) => value.id === current.group_id)?.name ??
                (current.group_id === null
                  ? "无权限组"
                  : `#${current.group_id}`)}
            </dd>
          </div>
          <div>
            <dt>总额度 / 已用</dt>
            <dd>
              {bytes(current.transfer_enable)} / {bytes(current.u + current.d)}
            </dd>
          </div>
          <div>
            <dt>到期时间（UTC）</dt>
            <dd>{expiry(current.plan_id, current.expired_at)}</dd>
          </div>
          <div>
            <dt>速率 / 在线设备</dt>
            <dd>
              {current.speed_limit ? `${current.speed_limit} Mbps` : "不限速率"}{" "}
              /{" "}
              {current.device_limit
                ? `${current.device_limit} 个在线 IP`
                : "不限设备"}
            </dd>
          </div>
          <div>
            <dt>重置策略</dt>
            <dd>{resetPolicyNames[current.reset_traffic_method]}</dd>
          </div>
          <div>
            <dt>下次重置（UTC）</dt>
            <dd>{dateUtc(current.next_reset_at)}</dd>
          </div>
        </dl>
        <div className="row-wrap section-gap">
          <Badge>配置版本 {current.config_version}</Badge>
          {!!current.banned && (
            <Badge tone="red">账户已封禁，调整权益不会自动解封</Badge>
          )}
        </div>
      </Panel>
      {success ? (
        <div className="stack-sm">
          <Alert kind="success">
            权益调整已生效，操作原因与调整前后状态已记录。
          </Alert>
          <Button
            variant="secondary"
            disabled={currentLoading || !!currentError}
            onClick={() => {
              setDraft(fromUser(current));
              setBaseVersion(current.config_version);
              setSuccess(false);
              setError("");
            }}
          >
            继续调整权益
          </Button>
        </div>
      ) : (
        <>
          <Alert kind="info">
            手动分配将按本次表单设置套餐、权限组、额度、有效期和使用限制。选中套餐后可载入默认值，也可保留自定义设置；请核对是否清空已用流量。
          </Alert>
          {catalogError && (
            <div className="stack-sm">
              <Alert>{catalogError}</Alert>
              <Button variant="secondary" onClick={refreshCatalog}>
                重试读取套餐与分组
              </Button>
            </div>
          )}
          {error && <Alert>{error}</Alert>}
          {stale && (
            <div className="stack-sm">
              <Alert kind="info">
                账户状态已发生变化，原草稿已保留。请对照上方最新权益核对后继续；不会自动覆盖其他管理员的修改。
              </Alert>
              <Button
                variant="secondary"
                disabled={busy || currentLoading || !!currentError}
                onClick={() => {
                  setBaseVersion(current.config_version);
                  setConflict(false);
                  setReview(null);
                  setConfirmed(false);
                  setError("");
                  requestId.reset();
                }}
              >
                已核对最新状态，保留草稿继续
              </Button>
            </div>
          )}
          <form className="stack" onSubmit={prepare}>
            <Field
              label="权益所属套餐"
              hint="切换套餐只改变归属，不会自动覆盖下方自定义额度、分组和限制。"
            >
              <select
                value={draft.planId}
                onChange={(event) => patch("planId", event.target.value)}
                disabled={locked || catalogLoading}
              >
                <option value="">撤销套餐权益</option>
                {plans.map((plan) => (
                  <option value={plan.id} key={plan.id}>
                    {plan.name}
                  </option>
                ))}
              </select>
            </Field>
            {draft.planId ? (
              <>
                <div className="row-between">
                  <p className="tiny muted">
                    可手动填写，或明确载入所选套餐的额度、分组、限制和重置策略。期限与已用流量不会随默认值改变。
                  </p>
                  <Button
                    variant="secondary"
                    disabled={
                      locked ||
                      !selectedPlan ||
                      catalogLoading ||
                      !!catalogError
                    }
                    onClick={applyDefaults}
                  >
                    使用套餐默认值
                  </Button>
                </div>
                <div
                  className="form-grid"
                  style={{
                    gridTemplateColumns:
                      "repeat(auto-fit, minmax(min(100%, 240px), 1fr))",
                  }}
                >
                  <Field label="权益权限分组">
                    <select
                      required
                      value={draft.groupId}
                      onChange={(event) => patch("groupId", event.target.value)}
                      disabled={locked}
                    >
                      <option value="" disabled>
                        请选择分组
                      </option>
                      {groups.map((group) => (
                        <option value={group.id} key={group.id}>
                          {group.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field
                    label="权益流量额度（GiB）"
                    hint="0 表示没有可用流量。保存时换算为整数 bytes。"
                  >
                    <Input
                      type="number"
                      min="0"
                      max={Number.MAX_SAFE_INTEGER / 1024 ** 3}
                      step="any"
                      required
                      value={draft.quotaGiB}
                      onChange={(event) =>
                        patch("quotaGiB", event.target.value)
                      }
                      disabled={locked}
                    />
                  </Field>
                  <Field label="权益速率上限（Mbps）" hint="0 表示不限速率。">
                    <Input
                      type="number"
                      min="0"
                      max="100000"
                      step="1"
                      required
                      value={draft.speed}
                      onChange={(event) => patch("speed", event.target.value)}
                      disabled={locked}
                    />
                  </Field>
                  <Field
                    label="权益在线设备额度"
                    hint="0 表示不限，按在线 IP 额度执行。"
                  >
                    <Input
                      type="number"
                      min="0"
                      max="10000"
                      step="1"
                      required
                      value={draft.devices}
                      onChange={(event) => patch("devices", event.target.value)}
                      disabled={locked}
                    />
                  </Field>
                  <Field
                    label="权益到期时间（UTC）"
                    hint="按 UTC 填写，页面不会根据浏览器时区换算。"
                  >
                    <Input
                      type="datetime-local"
                      step="1"
                      min="1970-01-01T00:00:00"
                      max={toUtcInput(
                        Math.floor(Date.now() / 1000) + 3155760000,
                      )}
                      required={!draft.permanent}
                      value={draft.expires}
                      onChange={(event) => patch("expires", event.target.value)}
                      disabled={locked || draft.permanent}
                    />
                  </Field>
                  <Field
                    label="权益流量重置策略"
                    hint={
                      draft.permanent
                        ? "不限时权益不自动重置。"
                        : resetPolicyDescriptions[draft.resetPolicy]
                    }
                  >
                    <select
                      value={draft.permanent ? "never" : draft.resetPolicy}
                      disabled={locked || draft.permanent}
                      onChange={(event) =>
                        patch("resetPolicy", event.target.value as ResetPolicy)
                      }
                    >
                      {Object.entries(resetPolicyNames).map(
                        ([value, label]) => (
                          <option value={value} key={value}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                  </Field>
                </div>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.permanent}
                    disabled={locked}
                    onChange={(event) =>
                      patch("permanent", event.target.checked)
                    }
                  />
                  不限时权益，不自动重置流量
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={draft.resetUsage}
                    disabled={locked}
                    onChange={(event) =>
                      patch("resetUsage", event.target.checked)
                    }
                  />
                  同时清空当前上传和下载用量
                </label>
                <p className="tiny muted">
                  {draft.resetUsage
                    ? "保存后已用流量归零。"
                    : `保留已用流量 ${bytes(current.u + current.d)}；如新额度低于已用流量，订阅会因流量耗尽而不可用。`}{" "}
                  同套餐、同重置策略且保留用量时，维持当前重置日期；其他情况从生效时重新计算。
                </p>
              </>
            ) : (
              <Alert>
                保存将撤销套餐，清空权限组、额度、速率、设备限制及已用流量，停止自动重置。账户仍可登录并联系服务支持。
              </Alert>
            )}
            <Field
              label="权益调整原因"
              hint="至少 5 个字符，供管理员审计与核对。"
            >
              <textarea
                minLength={5}
                maxLength={500}
                rows={3}
                required
                value={draft.note}
                onChange={(event) => patch("note", event.target.value)}
                disabled={locked}
              />
            </Field>
            {!review && (
              <Button
                type="submit"
                disabled={
                  busy ||
                  currentLoading ||
                  !!currentError ||
                  stale ||
                  catalogLoading ||
                  !!catalogError
                }
              >
                核对权益调整
              </Button>
            )}
          </form>
          {review && (
            <div className="stack">
              <Panel title="确认本次调整">
                <dl className="detail-list">
                  <div>
                    <dt>套餐</dt>
                    <dd>
                      {plans.find((plan) => plan.id === review.plan_id)?.name ??
                        "撤销套餐权益"}
                    </dd>
                  </div>
                  <div>
                    <dt>权限分组</dt>
                    <dd>
                      {groups.find((group) => group.id === review.group_id)
                        ?.name ?? "无权限组"}
                    </dd>
                  </div>
                  <div>
                    <dt>速率 / 在线设备</dt>
                    <dd>
                      {review.speed_limit
                        ? `${review.speed_limit} Mbps`
                        : "不限速率"}{" "}
                      /{" "}
                      {review.device_limit
                        ? `${review.device_limit} 个在线 IP`
                        : "不限设备"}
                    </dd>
                  </div>
                  <div>
                    <dt>总额度 / 已用</dt>
                    <dd>
                      {bytes(review.transfer_enable)} /{" "}
                      {review.reset_usage
                        ? "清零"
                        : `保留 ${bytes(current.u + current.d)}`}
                    </dd>
                  </div>
                  <div>
                    <dt>到期时间（UTC）</dt>
                    <dd>{expiry(review.plan_id, review.expired_at)}</dd>
                  </div>
                  <div>
                    <dt>重置策略</dt>
                    <dd>{resetPolicyNames[review.reset_traffic_method]}</dd>
                  </div>
                </dl>
              </Panel>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  disabled={busy}
                />
                我已核对，确认应用本次权益调整
              </label>
              <div className="modal-actions">
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setReview(null);
                    setConfirmed(false);
                  }}
                >
                  返回修改
                </Button>
                <Button
                  variant={review.plan_id === null ? "danger" : "primary"}
                  disabled={
                    !confirmed || stale || currentLoading || !!currentError
                  }
                  loading={busy}
                  onClick={() => {
                    void save();
                  }}
                >
                  确认保存权益
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SnapshotComparison({
  before,
  after,
  plans,
  groups,
}: {
  before: UserServiceSnapshot;
  after: UserServiceSnapshot;
  plans: AdminPlan[];
  groups: Group[];
}) {
  const value = (snapshot: UserServiceSnapshot) => [
    plans.find((plan) => plan.id === snapshot.plan_id)?.name ??
      (snapshot.plan_id === null ? "无套餐" : `#${snapshot.plan_id}`),
    groups.find((group) => group.id === snapshot.group_id)?.name ??
      (snapshot.group_id === null ? "无权限组" : `#${snapshot.group_id}`),
    bytes(snapshot.transfer_enable),
    bytes(snapshot.u + snapshot.d),
    expiry(snapshot.plan_id, snapshot.expired_at),
    snapshot.speed_limit ? `${snapshot.speed_limit} Mbps` : "不限速率",
    snapshot.device_limit ? `${snapshot.device_limit} 个在线 IP` : "不限设备",
    resetPolicyNames[snapshot.reset_traffic_method],
    dateUtc(snapshot.next_reset_at),
    String(snapshot.config_version),
  ];
  const previous = value(before),
    current = value(after);
  const labels = [
    "所属套餐",
    "权限分组",
    "总额度",
    "已用流量",
    "到期时间（UTC）",
    "速率",
    "设备",
    "重置策略",
    "下次重置（UTC）",
    "配置版本",
  ];
  return (
    <div className="table-scroll section-gap">
      <table role="table" className="data-table admin-responsive-table">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">
              项目
            </th>
            <th role="columnheader" scope="col">
              调整前
            </th>
            <th role="columnheader" scope="col">
              调整后
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {labels.map((label, index) => (
            <tr role="row" key={label}>
              <td role="cell" data-label="项目" className="admin-card-primary">
                {label}
              </td>
              <td role="cell" data-label="调整前">
                {previous[index]}
              </td>
              <td role="cell" data-label="调整后">
                {current[index]}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
