import "./UserPages.css";
import { useState, type FormEvent } from "react";
import {
  api,
  USER,
  ApiError,
  type RenewalPreview,
  type RenewalRedemption,
  type UserProfile,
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
  dateUtc,
  messageOf,
} from "@xboard/ui";

function RedemptionDetail({
  id,
  onClose,
}: {
  id: number;
  onClose: () => void;
}) {
  const query = useQuery<RenewalRedemption>(
    USER + "/gift-card/detail?id=" + id,
  );
  return (
    <Modal title="续费记录详情" onClose={onClose}>
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        {query.data && (
          <dl className="detail-list">
            <div>
              <dt>续费码名称</dt>
              <dd>{query.data.name}</dd>
            </div>
            <div>
              <dt>续费码标识</dt>
              <dd className="mono">{query.data.code_hint}</dd>
            </div>
            <div>
              <dt>套餐</dt>
              <dd>{query.data.plan_name}</dd>
            </div>
            <div>
              <dt>延长天数</dt>
              <dd>{query.data.days} 天</dd>
            </div>
            <div>
              <dt>原到期时间（UTC）</dt>
              <dd>{dateUtc(query.data.old_expired_at)}</dd>
            </div>
            <div>
              <dt>续费后到期（UTC）</dt>
              <dd>{dateUtc(query.data.new_expired_at)}</dd>
            </div>
            <div>
              <dt>流量处理</dt>
              <dd>{query.data.reset_traffic ? "已清零用量" : "保留用量"}</dd>
            </div>
            <div>
              <dt>兑换时间（UTC）</dt>
              <dd>{dateUtc(query.data.created_at)}</dd>
            </div>
          </dl>
        )}
      </QueryState>
    </Modal>
  );
}

export function Renewal({
  user,
  onChange,
}: {
  user: UserProfile;
  onChange: () => Promise<void>;
}) {
  const [code, setCode] = useState(""),
    [preview, setPreview] = useState<RenewalPreview | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [result, setResult] = useState<RenewalRedemption | null>(null),
    [page, setPage] = useState(1),
    [detail, setDetail] = useState<number | null>(null);
  const history = useQuery<RenewalRedemption[]>(
      USER + "/gift-card/history?page=" + page,
    ),
    requestId = useRequestId();
  const unavailable =
    user.plan_id === null
      ? "尚未分配套餐。请先联系管理员开通套餐权益，再使用续费码。"
      : user.expired_at === null
        ? "当前为不限时套餐，无需延长有效期。如需调整权益，请联系管理员。"
        : "";
  const check = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setPreview(null);
    setResult(null);
    try {
      setPreview(
        await api.post<RenewalPreview>(USER + "/gift-card/check", {
          code: code.trim(),
        }),
      );
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const redeem = async () => {
    if (!preview?.can_redeem) return;
    setBusy(true);
    setError("");
    const payload = {
      code: code.trim(),
      config_version: preview.config_version,
    };
    try {
      const redeemed = await api.post<RenewalRedemption>(
        USER + "/gift-card/redeem",
        { ...payload, request_id: requestId.forPayload(payload) },
      );
      setResult(redeemed);
      setCode("");
      setPreview(null);
      requestId.reset();
      setPage(1);
      history.reload();
      await onChange();
    } catch (error) {
      setError(messageOf(error));
      if (error instanceof ApiError && error.status === 409) {
        setPreview(null);
        await onChange();
        history.reload();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="user-page user-renewal">
      <PageHeader
        title="兑换续费"
        description="核对并兑换续费码，查询历史兑换记录。"
      />
      <div className="user-page-columns">
        <Panel
          title="使用续费码"
          description="续费码仅适用于已分配的同一套餐。"
        >
          <form
            className="stack"
            onSubmit={(event) => {
              void check(event);
            }}
          >
            {unavailable && (
              <Alert kind="info">
                {unavailable}
                联系管理员
              </Alert>
            )}
            {error && <Alert>{error}</Alert>}
            {result && (
              <Alert kind="success">
                续费成功，有效期已延长至 {dateUtc(result.new_expired_at)}
                （UTC）。
                {result.reset_traffic
                  ? "本周期已用流量已清零。"
                  : "原已用流量保持不变。"}
              </Alert>
            )}
            <Field
              label="续费码"
              hint="请完整粘贴管理员提供的代码，先核对再兑换。"
            >
              <Input
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                  setPreview(null);
                  setResult(null);
                  setError("");
                }}
                required
                maxLength={128}
                disabled={busy || !!unavailable}
                autoComplete="off"
                spellCheck={false}
                placeholder="输入续费码"
              />
            </Field>
            <Button
              loading={busy}
              disabled={!!unavailable || !code.trim()}
              type="submit"
            >
              核对续费码
            </Button>
          </form>
          {preview && (
            <div className="stack section-gap">
              <dl className="detail-list">
                <div>
                  <dt>续费内容</dt>
                  <dd>{preview.code_info.name}</dd>
                </div>
                <div>
                  <dt>适用套餐</dt>
                  <dd>{preview.code_info.plan_name}</dd>
                </div>
                <div>
                  <dt>延长天数</dt>
                  <dd>{preview.code_info.days} 天</dd>
                </div>
                <div>
                  <dt>当前到期（UTC）</dt>
                  <dd>{dateUtc(user.expired_at)}</dd>
                </div>
                <div>
                  <dt>预计续费后到期（UTC）</dt>
                  <dd>
                    {preview.reward_preview.expired_at === null
                      ? "当前不可续费"
                      : dateUtc(preview.reward_preview.expired_at)}
                  </dd>
                </div>
                <div>
                  <dt>本周期流量</dt>
                  <dd>
                    {preview.reward_preview.reset_package
                      ? "兑换时清零已用流量"
                      : "保留已用流量"}
                  </dd>
                </div>
                {preview.code_info.expires_at !== null && (
                  <div>
                    <dt>续费码有效至（UTC）</dt>
                    <dd>{dateUtc(preview.code_info.expires_at)}</dd>
                  </div>
                )}
              </dl>
              {!preview.can_redeem && (
                <Alert>
                  {preview.reason ?? "当前账户无法使用此续费码，请联系管理员。"}
                </Alert>
              )}
              <Button
                disabled={!preview.can_redeem}
                loading={busy}
                onClick={() => {
                  void redeem();
                }}
              >
                确认兑换续费
              </Button>
            </div>
          )}
        </Panel>
        <Panel title="续费说明">
          <div className="stack text-small muted">
            <p>
              套餐有效时，从原到期时间继续延长；已到期时，从兑换时间重新开始。每一天按
              UTC 的 24 小时计算。
            </p>
            <p>
              有效套餐续费保留管理员设定的流量额度、分组、速率和设备限制。只有续费码明确包含流量重置，或套餐已经到期重新开通时，才清空已用流量。
            </p>
            <p>
              核对不会消耗次数。实际兑换时会再次检查名额、账户状态和续费码有效期；如状态变化，请重新核对。
            </p>
          </div>
        </Panel>
      </div>
      <Panel
        title="我的续费记录"
        className="section-gap"
        action={
          <Button variant="ghost" onClick={history.reload}>
            刷新续费记录
          </Button>
        }
      >
        <QueryState
          loading={history.loading}
          error={history.error}
          retry={history.reload}
        >
          {history.data?.length ? (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>续费内容</th>
                    <th>延长</th>
                    <th>续费后到期（UTC）</th>
                    <th>流量</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {history.data.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div className="table-main">{item.name}</div>
                        <div className="table-secondary">
                          {item.plan_name} · {item.code_hint}
                        </div>
                      </td>
                      <td>{item.days} 天</td>
                      <td>{dateUtc(item.new_expired_at)}</td>
                      <td>
                        <Badge>
                          {item.reset_traffic ? "清零用量" : "保留用量"}
                        </Badge>
                      </td>
                      <td>
                        <Button
                          variant="secondary"
                          onClick={() => setDetail(item.id)}
                        >
                          详情
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="暂无续费记录"
              description="成功兑换后，将在这里记录有效期和流量处理结果。"
            />
          )}
          <Pager
            page={page}
            count={history.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {detail !== null && (
        <RedemptionDetail id={detail} onClose={() => setDetail(null)} />
      )}
    </div>
  );
}
