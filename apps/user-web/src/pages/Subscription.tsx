import "./UserPages.css";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  USER,
  type SubscribeInfo,
  type SubscriptionNode,
  type UserProfile,
} from "@xboard/api-client";
import type {
  SubscriptionInput,
  SubscriptionOutput,
  ActiveSubscriptionTemplates,
} from "@xboard/contracts";
import { protocol } from "@xboard/contracts";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Icon,
  Badge,
  Empty,
  QueryState,
  Alert,
  CopyButton,
  Field,
  Input,
  Modal,
  formatNames,
  messageOf,
} from "@xboard/ui";

type Format = SubscriptionInput["format"];
export function Subscription({
  user,
  onChange,
}: {
  user: UserProfile;
  onChange: () => Promise<void>;
}) {
  const info = useQuery<SubscribeInfo>(USER + "/getSubscribe"),
    nodes = useQuery<SubscriptionNode[]>(USER + "/server/fetch"),
    templates = useQuery<ActiveSubscriptionTemplates>(
      USER + "/subscribe/templates",
    );
  const [target, setTarget] = useState<Format>("clash"),
    [filter, setFilter] = useState(""),
    [exclude, setExclude] = useState(""),
    [selectedType, setSelectedType] = useState<
      SubscriptionNode["protocol"] | ""
    >("");
  const [output, setOutput] = useState<SubscriptionOutput | null>(null),
    [generating, setGenerating] = useState(false),
    [resetting, setResetting] = useState(false),
    [error, setError] = useState(""),
    [reset, setReset] = useState(false);
  const busy = generating || resetting;
  const worker = useRef<Worker | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const invalidatePreview = useCallback(() => {
    worker.current?.terminate();
    worker.current = null;
    clearTimeout(timer.current);
    setGenerating(false);
    setOutput(null);
  }, []);
  useEffect(
    () => () => {
      worker.current?.terminate();
      clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    invalidatePreview();
  }, [
    target,
    filter,
    exclude,
    selectedType,
    info.data?.uuid,
    nodes.data,
    templates.data,
    invalidatePreview,
  ]);
  const refresh = () => {
    invalidatePreview();
    setError("");
    info.reload();
    nodes.reload();
    templates.reload();
    void onChange();
  };
  let url = "";
  if (info.data) {
    const value = new URL(info.data.subscribe_url);
    value.searchParams.set("flag", target);
    if (filter.trim()) value.searchParams.set("filter", filter.trim());
    if (exclude.trim()) value.searchParams.set("exclude", exclude.trim());
    if (selectedType) value.searchParams.set("types", selectedType);
    url = value.toString();
  }
  const active =
    user.plan_id !== null &&
    (user.expired_at === null || user.expired_at > Date.now() / 1000) &&
    user.u + user.d < user.transfer_enable;
  const preview = () => {
    if (!info.data?.uuid || !nodes.data || !templates.data) return;
    invalidatePreview();
    setGenerating(true);
    setError("");
    const instance = new Worker(
      new URL("../workers/subscription.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.current = instance;
    timer.current = setTimeout(() => {
      if (worker.current !== instance) return;
      instance.terminate();
      worker.current = null;
      setGenerating(false);
      setError("生成超时，请减少节点或稍后重试。");
    }, 20000);
    instance.onmessage = (
      event: MessageEvent<{
        ok: boolean;
        result?: SubscriptionOutput;
        error?: string;
      }>,
    ) => {
      if (worker.current !== instance) return;
      clearTimeout(timer.current);
      worker.current = null;
      setGenerating(false);
      if (event.data.ok && event.data.result) setOutput(event.data.result);
      else setError(event.data.error ?? "生成失败");
      instance.terminate();
    };
    instance.onerror = () => {
      if (worker.current !== instance) return;
      clearTimeout(timer.current);
      worker.current = null;
      setGenerating(false);
      setError("订阅预览加载失败，请刷新页面后重试。");
      instance.terminate();
    };
    const template = templates.data.templates.find(
      (t) => t.format === target,
    )?.content;
    instance.postMessage({
      format: target,
      credential: info.data.uuid,
      nodes: nodes.data,
      ...(template ? { template } : {}),
      include: filter
        .split(/[|,｜]/)
        .map((v) => v.trim())
        .filter(Boolean),
      exclude: exclude
        .split(/[|,｜]/)
        .map((v) => v.trim())
        .filter(Boolean),
      types: selectedType ? [selectedType] : [],
    } satisfies SubscriptionInput);
  };
  const download = () => {
    if (!output || output.count === 0) return;
    const object = URL.createObjectURL(
      new Blob([output.content], { type: output.content_type }),
    );
    const a = document.createElement("a");
    a.href = object;
    a.download = `subscription.${target === "clash" || target === "stash" ? "yaml" : target === "sing_box" || target === "shadowsocks" ? "json" : "txt"}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(object), 1000);
  };
  const previewContent = () => {
    if (!output) return "";
    if (target === "quantumult_x" || target === "base64") {
      try {
        return new TextDecoder().decode(
          Uint8Array.from(atob(output.content), (char) => char.charCodeAt(0)),
        );
      } catch {
        return output.content;
      }
    }
    return output.content;
  };
  const resetToken = async () => {
    invalidatePreview();
    setResetting(true);
    setError("");
    try {
      await api.post(USER + "/resetSecurity");
      setReset(false);
      setOutput(null);
      info.reload();
      nodes.reload();
      templates.reload();
      await onChange();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setResetting(false);
    }
  };
  return (
    <div className="user-page">
      <PageHeader
        title="我的订阅"
        description="复制订阅地址、筛选节点或下载客户端配置。"
        action={
          <Button variant="secondary" disabled={resetting} onClick={refresh}>
            <Icon name="refresh" size={16} />
            刷新
          </Button>
        }
      />
      {!active && (
        <Alert kind="info">
          当前订阅不可用。请核对套餐有效期与剩余流量；使用续费码延长套餐，或联系管理员分配权益。
        </Alert>
      )}
      <Panel
        title="获取订阅"
        description="订阅链接包含你的访问凭据，请妥善保管。"
        className="section-gap"
      >
        <QueryState
          loading={info.loading}
          error={info.error}
          retry={info.reload}
        >
          <div className="form-grid">
            <Field label="客户端格式">
              <select
                disabled={busy}
                value={target}
                onChange={(e) => setTarget(e.target.value as Format)}
              >
                {Object.entries(formatNames).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="协议筛选"
              hint="同时应用于订阅链接与配置预览；不兼容客户端格式的线路仍会跳过。"
            >
              <select
                disabled={busy}
                value={selectedType}
                onChange={(event) =>
                  setSelectedType(
                    event.target.value as SubscriptionNode["protocol"] | "",
                  )
                }
              >
                <option value="">全部协议</option>
                {protocol.options.map((type) => (
                  <option key={type} value={type}>
                    {type === "socks"
                      ? "SOCKS5"
                      : type === "http"
                        ? "HTTP / HTTPS"
                        : type.toUpperCase()}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="包含线路"
              hint="按节点名称或标签匹配，多个关键词用逗号分隔。"
            >
              <Input
                disabled={busy}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                maxLength={300}
                placeholder="例如：香港,日本"
              />
            </Field>
            <Field label="排除线路" hint="排除匹配的名称或标签。">
              <Input
                disabled={busy}
                value={exclude}
                onChange={(e) => setExclude(e.target.value)}
                maxLength={300}
                placeholder="例如：测试"
              />
            </Field>
          </div>
          <div className="subscription-link section-gap">
            <input
              value={url}
              readOnly
              aria-label="订阅链接"
              onFocus={(e) => e.currentTarget.select()}
            />
            <CopyButton value={url} label="复制订阅" />
          </div>
          <div className="row-between section-gap">
            <p className="tiny muted">
              Clash 使用 Mihomo 配置；不兼容当前格式的线路会自动跳过。
            </p>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setReset(true)}
            >
              重置订阅凭据
            </Button>
          </div>
        </QueryState>
      </Panel>
      <div className="user-page-stack section-gap">
        <Panel
          title="可用线路"
          description={
            nodes.data
              ? `${nodes.data.length} 条线路，按你的套餐权限展示。`
              : "正在读取套餐线路。"
          }
        >
          <QueryState
            loading={nodes.loading}
            error={nodes.error}
            retry={nodes.reload}
          >
            {nodes.data?.length ? (
              <div className="user-node-list">
                <div className="user-node-heading" aria-hidden="true">
                  <span>节点名称</span>
                  <span>标签</span>
                  <span>协议</span>
                </div>
                {nodes.data.map((n) => (
                  <article key={n.id} className="user-node-row">
                    <strong>{n.name}</strong>
                    <span className="user-node-tags">
                      {n.tags.join(" · ") || "—"}
                    </span>
                    <Badge>
                      {n.protocol === "shadowsocks" &&
                      n.cipher.startsWith("2022-")
                        ? "SS2022"
                        : n.protocol === "socks"
                          ? "SOCKS5"
                          : n.protocol === "http"
                            ? n.tls.enabled
                              ? "HTTPS"
                              : "HTTP"
                            : n.protocol.toUpperCase()}
                      {n.tls.reality_public_key ? " / Reality" : ""}
                    </Badge>
                  </article>
                ))}
              </div>
            ) : (
              <Empty
                title="暂无可用线路"
                description="开通有效套餐后，将显示你可以使用的线路。"
              />
            )}
          </QueryState>
        </Panel>
        <Panel
          title="配置预览"
          description="检查所选客户端格式与过滤条件的输出结果。"
        >
          <div className="stack">
            <p className="text-small muted">
              生成前会应用你选择的格式与过滤条件。部分客户端支持的协议较少，请检查跳过线路提示。
            </p>
            <Button
              disabled={
                !active ||
                info.loading ||
                nodes.loading ||
                templates.loading ||
                !!templates.error ||
                !!info.error ||
                !!nodes.error ||
                !info.data?.uuid ||
                !nodes.data?.length
              }
              loading={busy}
              onClick={preview}
            >
              <Icon name="globe" size={16} />
              生成预览
            </Button>
            {templates.error && (
              <Alert>
                {templates.error}
                <Button variant="ghost" onClick={templates.reload}>
                  重新加载模板
                </Button>
              </Alert>
            )}
            {templates.data && (
              <p className="tiny muted">
                当前模板：
                {templates.data.templates.find((t) => t.format === target)
                  ?.name ?? "系统默认"}
                。刷新订阅信息可载入最新版本。
              </p>
            )}
            {error && !reset && <Alert>{error}</Alert>}
            {output && (
              <>
                <div className="preview-caption">
                  <span>{output.count} 条可用线路</span>
                  <Button
                    variant="ghost"
                    onClick={download}
                    disabled={output.count === 0}
                  >
                    <Icon name="download" size={15} />
                    下载配置
                  </Button>
                </div>
                {output.warnings.length > 0 && (
                  <Alert kind="info">
                    {output.warnings.length}{" "}
                    条线路不受当前客户端配置支持，已跳过。可以尝试 Clash /
                    Mihomo 或 Sing-box。
                  </Alert>
                )}
                {output.count === 0 && (
                  <Alert kind="info">
                    没有匹配的线路，请调整过滤条件或客户端格式。
                  </Alert>
                )}
                <pre className="preview">{previewContent()}</pre>
              </>
            )}
          </div>
        </Panel>
      </div>
      {reset && (
        <Modal
          title="重置订阅凭据"
          onClose={() => {
            if (!busy) setReset(false);
          }}
        >
          <div className="stack">
            <p className="text-small">
              重置后，原订阅链接与节点连接凭据将失效。你需要在所有客户端中重新导入新链接。
            </p>
            {error && <Alert>{error}</Alert>}
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setReset(false)}
              >
                保留当前凭据
              </Button>
              <Button
                variant="danger"
                loading={busy}
                onClick={() => {
                  void resetToken();
                }}
              >
                确认重置
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
