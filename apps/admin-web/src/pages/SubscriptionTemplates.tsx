import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ADMIN, api } from "@xboard/api-client";
import {
  templateClients,
  templateFormat,
  type TemplateEditorValue,
  type TemplateFormat,
} from "@xboard/contracts";
import {
  Alert,
  Button,
  Loading,
  Panel,
  QueryState,
  messageOf,
  useQuery,
} from "@xboard/ui";
import "./SubscriptionTemplates.css";

const CodeEditor = lazy(() => import("./SubscriptionTemplateEditor"));
const endpoint = ADMIN + "/subscribe/template/editor";
const clients = templateFormat.options;
const labels = (format: TemplateFormat) => {
  const { name } = templateClients[format];
  if (format === "surge")
    return {
      title: "Surge 配置模板",
      help: "配置 Surge 订阅模板，支持 Surge 配置文件格式",
    };
  if (format === "surfboard")
    return { title: "Surfboard 配置模版", help: "配置 Surfboard 订阅模版" };
  return {
    title: name + " 订阅模板",
    help: "配置 " + name + " 的订阅模板格式",
  };
};

function ClientEditor({
  initial,
  active,
}: {
  initial: TemplateEditorValue;
  active: boolean;
}) {
  const [draft, setDraft] = useState(initial.source);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [conflict, setConflict] = useState(false);
  const state = useRef({
    saved: initial,
    draft: initial.source,
    busy: false,
    conflict: false,
  });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(false);
  const title = labels(initial.format);

  async function save() {
    clearTimeout(timer.current);
    const current = state.current;
    if (
      current.busy ||
      current.conflict ||
      current.draft === current.saved.source
    )
      return;
    const sent = current.draft;
    current.busy = true;
    if (mounted.current) {
      setStatus("正在保存…");
      setError("");
    }
    try {
      const saved = await api.post<TemplateEditorValue>(endpoint, {
        format: initial.format,
        source: sent,
        id: current.saved.id,
        revision: current.saved.revision,
      });
      current.saved = saved;
      if (current.draft === sent) {
        current.draft = saved.source;
        if (mounted.current) {
          setDraft(saved.source);
          setStatus("已自动保存");
        }
      }
    } catch (cause) {
      const outOfDate =
        cause instanceof Error &&
        "code" in cause &&
        cause.code === "template_conflict";
      current.conflict = outOfDate;
      if (mounted.current) {
        setConflict(outOfDate);
        if (current.draft === sent || outOfDate) {
          setError(messageOf(cause));
          setStatus("");
        }
      }
    } finally {
      current.busy = false;
      if (
        !current.conflict &&
        current.draft !== sent &&
        current.draft !== current.saved.source
      )
        void save();
    }
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      void save();
    };
  }, []);
  useEffect(() => {
    if (!active && timer.current !== undefined) void save();
  }, [active]);
  const change = (value: string) => {
    state.current.draft = value;
    setDraft(value);
    if (state.current.conflict) return;
    setError("");
    setStatus("");
    clearTimeout(timer.current);
    if (value !== state.current.saved.source)
      timer.current = setTimeout(() => void save(), 1500);
  };
  const reload = async () => {
    try {
      const rows = await api.get<TemplateEditorValue[]>(endpoint);
      const saved = rows.find((row) => row.format === initial.format)!;
      if (!mounted.current) return;
      state.current = {
        saved,
        draft: saved.source,
        busy: false,
        conflict: false,
      };
      setDraft(saved.source);
      setConflict(false);
      setError("");
      setStatus("");
    } catch (cause) {
      if (mounted.current) setError(messageOf(cause));
    }
  };
  return (
    <div
      role="tabpanel"
      id={"template-panel-" + initial.format}
      aria-labelledby={"template-tab-" + initial.format}
      hidden={!active}
      className="admin-template-panel"
    >
      {active && (
        <>
          <label>{title.title}</label>
          <Suspense
            fallback={
              <div className="admin-template-editor">
                <Loading />
              </div>
            }
          >
            <CodeEditor
              value={draft}
              syntax={templateClients[initial.format].syntax}
              label={title.title}
              onChange={change}
            />
          </Suspense>
          <p>{title.help}</p>
          {status && (
            <span className="admin-template-save" role="status">
              {status}
            </span>
          )}
          {error && (
            <Alert>
              {error}{" "}
              {conflict ? (
                <Button variant="ghost" onClick={() => void reload()}>
                  重新载入
                </Button>
              ) : (
                <Button variant="ghost" onClick={() => void save()}>
                  重试
                </Button>
              )}
            </Alert>
          )}
        </>
      )}
    </div>
  );
}

export function SubscriptionTemplatesPage() {
  const [selected, setSelected] = useState<TemplateFormat>("sing_box");
  const query = useQuery<TemplateEditorValue[]>(endpoint);
  return (
    <Panel
      title="订阅模板"
      description="配置各个客户端的订阅模板"
      className="admin-template-settings"
    >
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        <div className="admin-template-tabs-viewport">
          <div
            className="admin-template-tabs"
            role="tablist"
            aria-label="订阅模板客户端"
          >
            {clients.map((format, i) => (
              <button
                key={format}
                type="button"
                role="tab"
                id={"template-tab-" + format}
                aria-selected={format === selected}
                aria-controls={"template-panel-" + format}
                tabIndex={format === selected ? 0 : -1}
                onClick={() => setSelected(format)}
                onKeyDown={(e) => {
                  if (
                    !["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)
                  )
                    return;
                  e.preventDefault();
                  const index =
                    e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? clients.length - 1
                        : (i +
                            (e.key === "ArrowRight" ? 1 : -1) +
                            clients.length) %
                          clients.length;
                  const next = clients[index]!;
                  setSelected(next);
                  document.getElementById("template-tab-" + next)?.focus();
                }}
              >
                {templateClients[format].name}
              </button>
            ))}
          </div>
        </div>
        {query.data?.map((initial) => (
          <ClientEditor
            key={initial.format}
            initial={initial}
            active={selected === initial.format}
          />
        ))}
      </QueryState>
    </Panel>
  );
}
