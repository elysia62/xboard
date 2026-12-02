import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useId,
  Fragment,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type FormEvent,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
} from "react";
import {
  api,
  ApiError,
  USER,
  PASSPORT,
  type UserProfile,
  type SiteConfig,
  type TrafficDay,
  type ResetPolicy,
  type PlanResetPolicy,
} from "@xboard/api-client";
export { NoticeContent } from "./NoticeContent";
export { MarkdownContent, MarkdownEditor } from "./Markdown";
export { initializeAppearance } from "./appearance";
import { ThemeSwitch } from "./appearance";
import { userNavigationPaths, userControlPaths } from "./user-icons";

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "操作失败，请稍后重试。";
export const bytes = (n: number) => {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const index = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** index).toLocaleString("zh-CN", { maximumFractionDigits: index > 0 ? 2 : 0 })} ${["B", "KiB", "MiB", "GiB", "TiB"][index]}`;
};
export const date = (n: number | null, time = false) =>
  n === null
    ? "不限时"
    : new Date(n * 1000).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        ...(time ? { hour: "2-digit", minute: "2-digit" } : {}),
      });
export const dateUtc = (value: number | null | undefined) =>
  value === null || value === undefined
    ? "无自动重置计划"
    : new Date(value * 1000).toISOString().slice(0, 16).replace("T", " ") +
      " UTC";
export const resetPolicyNames: Record<ResetPolicy, string> = {
  first_day_month: "每月1号",
  monthly: "按月重置",
  never: "不重置",
  first_day_year: "每年1月1号",
  yearly: "按年重置",
};
export const planResetPolicyNames: Record<PlanResetPolicy, string> = {
  inherit: "跟随系统设置",
  first_day_month: "每月首日",
  monthly: "每月购买日",
  never: "不重置",
  first_day_year: "每年首日",
  yearly: "每年购买日",
};
export const resetPolicyDescriptions: Record<PlanResetPolicy, string> = {
  monthly:
    "按权益生效或套餐变更时的 UTC 日期每月重置，目标月没有该日期时使用月末。",
  first_day_month: "每月 1 日按 UTC 日历重置本周期用量。",
  first_day_year: "每年 1 月 1 日按 UTC 日历重置本周期用量。",
  yearly: "按权益生效或套餐变更时的 UTC 月日每年重置；闰日按目标年的月末处理。",
  never: "保留累计用量，直到权益操作明确包含重置，或由管理员执行重置。",
  inherit:
    "创建新权益时采用系统默认策略。系统设置变化不会直接修改当前生效的权益。",
};
export const resetSourceNames = {
  cron: "自动重置",
  order: "历史重置",
  admin: "管理员重置",
} as const;
export const formatNames = {
  clash: "Clash",
  clashmeta: "Clash Meta / Mihomo",
  sing_box: "Sing-box",
  surge: "Surge",
  quantumult_x: "Quantumult X",
  base64: "通用订阅",
  loon: "Loon",
  stash: "Stash",
  surfboard: "Surfboard",
  shadowrocket: "Shadowrocket",
  shadowsocks: "Shadowsocks (SIP008)",
} as const;

export function useQuery<T>(path: string | null) {
  const [state, setState] = useState<{
    path: string | null;
    data: T | null;
    error: string;
    loading: boolean;
  }>({ path, data: null, error: "", loading: !!path });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    if (!path) {
      setState({ path, data: null, error: "", loading: false });
      return;
    }
    const controller = new AbortController();
    setState((previous) => ({
      path,
      data: previous.path === path ? previous.data : null,
      error: "",
      loading: true,
    }));
    api
      .get<T>(path, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ path, data, error: "", loading: false });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setState((previous) => ({
            ...previous,
            error: messageOf(error),
            loading: false,
          }));
      });
    return () => controller.abort();
  }, [path, version]);
  // Changing a page or filter never renders a response from the previous key.
  return state.path === path
    ? { ...state, reload }
    : { path, data: null, error: "", loading: !!path, reload };
}

/** Keep retries of the same draft idempotent; editing the draft creates a new intent. */
export function useRequestId() {
  const previous = useRef<{ signature: string; id: string } | null>(null);
  const forPayload = (payload: unknown) => {
    const signature = JSON.stringify(payload);
    if (!previous.current || previous.current.signature !== signature)
      previous.current = { signature, id: crypto.randomUUID() };
    return previous.current.id;
  };
  return {
    forPayload,
    reset: () => {
      previous.current = null;
    },
  };
}

export function useSession() {
  const [user, updateUser] = useState<UserProfile | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const currentUser = useRef<UserProfile | null>(null);
  const pending = useRef<AbortController | null>(null);
  const sessionChannel = useRef<BroadcastChannel | null>(null);
  const setUser = useCallback((value: UserProfile | null, announce = true) => {
    pending.current?.abort();
    currentUser.current = value;
    updateUser(value);
    setError("");
    setNotice("");
    setLoading(false);
    // The HttpOnly cookie is shared by both applications; never broadcast credentials.
    if (announce) sessionChannel.current?.postMessage("session-changed");
  }, []);
  const endSession = useCallback(
    (message = "", announce = true) => {
      setUser(null, announce);
      setNotice(message);
    },
    [setUser],
  );
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const result = await api.get<UserProfile>(
        USER + "/info",
        controller.signal,
      );
      if (!controller.signal.aborted) {
        currentUser.current = result;
        updateUser(result);
        setError("");
      }
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof ApiError && e.status === 401) endSession("", false);
      else setError(messageOf(e));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [endSession]);
  useEffect(() => {
    const expired = () =>
      endSession(currentUser.current ? "登录已失效，请重新登录。" : "", false);
    window.addEventListener("xboard:unauthenticated", expired);
    const recheck = () => {
      pending.current?.abort();
      currentUser.current = null;
      updateUser(null);
      setError("");
      setNotice("");
      setLoading(true);
      void refresh();
    };
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel("xboard-session");
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data === "session-changed") recheck();
      };
      sessionChannel.current = channel;
    }
    const focused = () => {
      void refresh();
    };
    window.addEventListener("focus", focused);
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) recheck();
    };
    window.addEventListener("pageshow", restored);
    void refresh();
    return () => {
      pending.current?.abort();
      sessionChannel.current?.close();
      sessionChannel.current = null;
      window.removeEventListener("xboard:unauthenticated", expired);
      window.removeEventListener("focus", focused);
      window.removeEventListener("pageshow", restored);
    };
  }, [refresh, endSession]);
  const logout = async () => {
    await api.post(USER + "/logout");
    endSession();
  };
  return { user, loading, error, notice, refresh, logout, setUser, endSession };
}

export function appHref(to: string, basePath = "") {
  const base = basePath.replace(/\/$/, "");
  return base + (to.startsWith("/") ? to : "/" + to);
}

function applicationPath(base: string) {
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  return base && (pathname === base || pathname.startsWith(base + "/"))
    ? pathname.slice(base.length) || "/"
    : pathname;
}

export function useRoute(basePath = "") {
  const base = basePath.replace(/\/$/, "");
  const [path, setPath] = useState(() => applicationPath(base));
  useEffect(() => {
    const change = () => setPath(applicationPath(base));
    window.addEventListener("popstate", change);
    return () => window.removeEventListener("popstate", change);
  }, [base]);
  const navigate = (to: string) => {
    window.history.pushState({}, "", appHref(to, base));
    setPath(applicationPath(base));
    window.scrollTo({ top: 0 });
  };
  return { path, navigate };
}

export type IconName =
  | "grid"
  | "globe"
  | "layers"
  | "gift"
  | "message"
  | "settings"
  | "users"
  | "chart"
  | "bell"
  | "shield"
  | "logout"
  | "arrow"
  | "plus"
  | "copy"
  | "check"
  | "close"
  | "menu"
  | "refresh"
  | "download"
  | "search";
const paths: Record<IconName, ReactNode> = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3 12h18M5 7h14M5 17h14" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5" />
    </>
  ),
  gift: (
    <>
      <path d="M3 8h18v4H3zM5 12v9h14v-9M12 8v13" />
      <path d="M12 8C2 8 5-1 10 4l2 4ZM12 8c10 0 7-9 2-4l-2 4Z" />
    </>
  ),
  message: <path d="M21 11a9 9 0 0 1-9 9H4l-3 2 2-7A9 9 0 1 1 21 11Z" />,
  settings: (
    <>
      <path d="M4 7h16M4 17h16" />
      <circle cx="9" cy="7" r="3" />
      <circle cx="15" cy="17" r="3" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="7" r="4" />
      <path d="M2 21v-3a7 7 0 0 1 14 0v3M16 3a4 4 0 0 1 0 8M19 14a6 6 0 0 1 3 7" />
    </>
  ),
  chart: (
    <>
      <path d="M3 3v18h19M7 16l5-6 4 3 5-8" />
    </>
  ),
  bell: (
    <>
      <path d="M6 9a6 6 0 0 1 12 0c0 8 3 8 3 9H3c0-1 3-1 3-9ZM10 22h4" />
    </>
  ),
  shield: (
    <>
      <path d="m12 2 9 4v6c0 6-9 10-9 10S3 18 3 12V6l9-4Z" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  logout: (
    <>
      <path d="M9 3H3v18h6M9 12h13m-5-5 5 5-5 5" />
    </>
  ),
  arrow: <path d="M4 12h16m-6-6 6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  copy: (
    <>
      <rect x="8" y="8" width="12" height="13" rx="2" />
      <path d="M15 8V3H3v12h5" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  menu: <path d="M3 6h18M3 12h18M3 18h18" />,
  refresh: (
    <>
      <path d="M20 8a9 9 0 1 0 1 8M20 3v6h-6" />
    </>
  ),
  download: <path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4" />,
  search: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="m15 15 7 7" />
    </>
  ),
};
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
export function Button({
  children,
  loading,
  variant = "primary",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  loading?: boolean;
  variant?: "primary" | "secondary" | "ghost" | "danger";
}) {
  return (
    <button
      {...props}
      type={type}
      className={`button button-${variant} ${props.className ?? ""}`}
      disabled={props.disabled || loading}
    >
      {loading && <span className="spinner" />}
      {children}
    </button>
  );
}
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const control = isValidElement(children)
    ? cloneElement(
        children as ReactElement<{ id: string; "aria-describedby"?: string }>,
        {
          id,
          ...(hint ? { "aria-describedby": id + "-hint" } : {}),
        },
      )
    : children;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {control}
      {hint && <small id={id + "-hint"}>{hint}</small>}
    </div>
  );
}
export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  const [visible, setVisible] = useState(false);
  if (props.type !== "password")
    return <input {...props} className={`input ${props.className ?? ""}`} />;
  return (
    <div className="password-input">
      <input
        {...props}
        type={visible ? "text" : "password"}
        className={`input ${props.className ?? ""}`}
      />
      <button
        type="button"
        className="icon-button"
        disabled={props.disabled}
        aria-label={visible ? "隐藏密码" : "显示密码"}
        aria-pressed={visible}
        onClick={() => setVisible((value) => !value)}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {!visible && <path d="m3 3 18 18" />}
        </svg>
      </button>
    </div>
  );
}
export function Alert({
  children,
  kind = "error",
}: {
  children: ReactNode;
  kind?: "error" | "success" | "info";
}) {
  return (
    <div
      className={`alert alert-${kind}`}
      role={kind === "error" ? "alert" : "status"}
    >
      {children}
    </div>
  );
}
export function Loading() {
  return (
    <div className="loading" role="status">
      <span className="spinner" />
      正在加载…
    </div>
  );
}
export function Empty({
  title = "暂无数据",
  description,
  action,
}: {
  title?: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name="layers" size={28} />
      </div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {action && <div className="page-action">{action}</div>}
    </div>
  );
}
export function Panel({
  title,
  description,
  action,
  children,
  className = "",
}: {
  title?: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      {title && (
        <div className="panel-heading">
          <div>
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
export function Stat({
  label,
  value,
  detail,
  icon,
}: {
  label: string;
  value: ReactNode;
  detail: string;
  icon: IconName;
}) {
  return (
    <div className="stat">
      <div className="stat-top">
        <span>{label}</span>
        <Icon name={icon} />
      </div>
      <strong
        className={
          typeof value === "string" && value.length > 9 ? "stat-compact" : ""
        }
      >
        {value}
      </strong>
      <small>{detail}</small>
    </div>
  );
}
export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "green" | "amber" | "red";
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
export function QueryState({
  loading,
  error,
  retry,
  children,
}: {
  loading: boolean;
  error: string;
  retry: () => void;
  children: ReactNode;
}) {
  if (loading) return <Loading />;
  if (error)
    return (
      <div className="stack">
        <Alert>{error}</Alert>
        <Button variant="secondary" onClick={retry}>
          重试
        </Button>
      </div>
    );
  return <>{children}</>;
}
export function Pager({
  page,
  count,
  onChange,
}: {
  page: number;
  count: number;
  onChange: (page: number) => void;
}) {
  return (
    <div className="pager">
      <span>
        第 {page} 页 · 本页 {count} 条
      </span>
      <Button
        variant="ghost"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        上一页
      </Button>
      <Button
        variant="ghost"
        disabled={count < 50}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </Button>
    </div>
  );
}
export function CopyButton({
  value,
  label = "复制",
  successLabel = "已复制",
  manualCopyLabel,
}: {
  value: string;
  label?: string;
  successLabel?: string;
  manualCopyLabel?: string;
}) {
  const [copied, setCopied] = useState(false),
    [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setCopied(false);
    setError("");
    return () => clearTimeout(timer.current);
  }, [value]);
  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error("clipboard_unavailable");
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setError("");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("无法访问剪贴板，请手动复制。");
    }
  };
  return (
    <>
      <Button
        variant="secondary"
        disabled={!value}
        onClick={() => {
          void copy();
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={16} />
        {copied ? successLabel : label}
      </Button>
      {error && (
        <div className="copy-error">
          <small role="alert">{error}</small>
          {manualCopyLabel && (
            <Input
              aria-label={manualCopyLabel}
              readOnly
              value={value}
              onFocus={(event) => event.currentTarget.select()}
            />
          )}
        </div>
      )}
    </>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  className = "",
  headerAside,
  description,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  className?: string;
  headerAside?: ReactNode;
  description?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const outside = (event: React.MouseEvent<HTMLDialogElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`modal ${wide ? "modal-wide" : ""} ${className}`}
      onPointerDown={(event) => {
        backdropPress.current =
          event.target === event.currentTarget && outside(event);
      }}
      onClick={(event) => {
        if (
          backdropPress.current &&
          event.target === event.currentTarget &&
          outside(event)
        )
          onClose();
        backdropPress.current = false;
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="modal-title">
        <h2 id={titleId}>{title}</h2>
        {headerAside}
        <button className="icon-button" onClick={onClose} aria-label="关闭">
          <Icon name="close" />
        </button>
      </div>
      {description && <p className="modal-description">{description}</p>}
      {children}
    </dialog>
  );
}

export interface NavItem {
  path: string;
  label: string;
  icon: IconName;
  group?: string;
  groupIcon?: IconName;
}

function readCollapsed(admin: boolean) {
  try {
    return (
      localStorage.getItem(`xboard:${admin ? "admin" : "user"}:sidebar`) ===
      "collapsed"
    );
  } catch {
    return false;
  }
}

function UserNavigationIcon({ name }: { name: IconName }) {
  const path = userNavigationPaths[name];
  return path ? (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  ) : (
    <Icon name={name} size={18} />
  );
}

export function Shell({
  children,
  nav,
  path,
  navigate,
  user,
  onLogout,
  admin = false,
  basePath = "",
  headerContent,
}: {
  children: ReactNode;
  nav: NavItem[];
  path: string;
  navigate: (to: string) => void;
  user: UserProfile;
  onLogout: () => Promise<void>;
  admin?: boolean;
  basePath?: string;
  headerContent?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => readCollapsed(admin));
  const [error, setError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState<Record<string, boolean>>({});
  const mediaQuery = admin ? "(max-width: 767px)" : "(max-width: 950px)";
  const [mobile, setMobile] = useState(() => matchMedia(mediaQuery).matches);
  const sidebar = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const accountId = useId();
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const accountMenu = useRef<HTMLDivElement>(null);
  const accountCloseTimer = useRef<number | undefined>(undefined);
  const [accountOpen, setAccountOpen] = useState(false);
  const navId = useId();
  const site = useQuery<SiteConfig>("/api/v1/guest/comm/config");
  const current = nav.find((n) => n.path === path) ?? nav[0];
  const title = current?.label ?? "仪表盘";
  const rail = admin && collapsed && !mobile;
  const positionAccount = () => {
    const trigger = accountTrigger.current;
    const menu = accountMenu.current;
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.right = `${Math.max(8, innerWidth - rect.right)}px`;
  };
  const keepAccountOpen = () => window.clearTimeout(accountCloseTimer.current);
  const scheduleAccountClose = () => {
    if (admin || !matchMedia("(hover: hover)").matches) return;
    keepAccountOpen();
    accountCloseTimer.current = window.setTimeout(() => {
      if (!accountMenu.current?.matches(":focus-within"))
        accountMenu.current?.hidePopover();
    }, 160);
  };
  useEffect(() => {
    const close = () => accountMenu.current?.hidePopover();
    window.addEventListener("resize", close);
    return () => {
      keepAccountOpen();
      window.removeEventListener("resize", close);
    };
  }, []);
  const groups = [...new Set(nav.map((item) => item.group ?? ""))];
  const changeCollapsed = (value: boolean) => {
    setCollapsed(value);
    try {
      localStorage.setItem(
        `xboard:${admin ? "admin" : "user"}:sidebar`,
        value ? "collapsed" : "expanded",
      );
    } catch {
      /* The toggle also works without storage. */
    }
  };
  useEffect(() => {
    const query = matchMedia(mediaQuery);
    const change = () => {
      setMobile(query.matches);
      setOpen(false);
    };
    change();
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [mediaQuery]);
  useEffect(() => {
    if (current?.group)
      setGroupsOpen((previous) => ({ ...previous, [current.group!]: true }));
  }, [current?.group]);
  useEffect(() => {
    if (!open || !mobile) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sidebar.current
      ?.querySelector<HTMLButtonElement>(".sidebar-close")
      ?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
      if (event.key !== "Tab") return;
      const targets = [
        ...(sidebar.current?.querySelectorAll<HTMLElement>(
          "a[href], button:not(:disabled)",
        ) ?? []),
      ].filter((el) => el.getClientRects().length);
      const first = targets[0],
        last = targets.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", keydown);
      menuButton.current?.focus();
    };
  }, [open, mobile]);
  useEffect(() => {
    document.title = `${title} ${admin ? "·" : "|"} ${site.data?.site_name || "Xboard"}`;
  }, [admin, title, site.data?.site_name]);
  useEffect(() => {
    const sync = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  useEffect(() => {
    document.getElementById("main-content")?.scrollTo({ top: 0 });
  }, [path]);
  const logout = () => {
    setLoggingOut(true);
    setError("");
    void onLogout()
      .catch((e) => setError(messageOf(e)))
      .finally(() => setLoggingOut(false));
  };
  const follow = (event: React.MouseEvent<HTMLAnchorElement>, to: string) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    navigate(to);
    setOpen(false);
  };
  const navLink = (item: NavItem) => (
    <a
      key={item.path}
      href={appHref(item.path, basePath)}
      aria-current={path === item.path ? "page" : undefined}
      className={`nav-item ${path === item.path ? "active" : ""}`}
      title={rail ? item.label : undefined}
      onClick={(event) => follow(event, item.path)}
    >
      {admin ? (
        <Icon name={item.icon} size={18} />
      ) : (
        <UserNavigationIcon name={item.icon} />
      )}
      <span className="nav-label">{item.label}</span>
    </a>
  );
  return (
    <div
      className={`app-shell ${admin ? "admin-shell" : "user-shell"} ${collapsed ? "sidebar-collapsed" : ""}`}
      data-mobile={mobile}
    >
      <a className="skip-link" href="#main-content">
        跳转到内容
      </a>
      {mobile && open && (
        <button
          type="button"
          className="sidebar-overlay"
          aria-label="关闭菜单"
          tabIndex={-1}
          onClick={() => setOpen(false)}
        />
      )}
      <aside
        ref={sidebar}
        id={navId}
        className={`sidebar ${open ? "sidebar-open" : ""}`}
        aria-label={admin ? "管理导航" : "用户导航"}
        role={mobile && open ? "dialog" : undefined}
        aria-modal={mobile && open ? true : undefined}
        inert={(mobile && !open) || (!mobile && collapsed && !admin)}
      >
        <div className="sidebar-header">
          <a
            href={appHref("/", basePath)}
            className="brand"
            onClick={(event) => follow(event, "/")}
            aria-label={site.data?.site_name || "Xboard"}
          >
            {site.data?.logo ? (
              <img
                className="brand-logo site-logo"
                src={site.data.logo}
                alt=""
                referrerPolicy="no-referrer"
              />
            ) : (
              admin && (
                <svg
                  className="brand-logo"
                  width="30"
                  height="30"
                  viewBox="0 0 256 256"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="16"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="m208 128-80 80M192 40 40 192" />
                </svg>
              )
            )}
            <span className="brand-title">
              {site.data?.site_name || "Xboard"}
            </span>
          </a>
          {mobile && (
            <button
              type="button"
              className="icon-button sidebar-close"
              aria-label="关闭菜单"
              onClick={() => setOpen(false)}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        <nav aria-label={admin ? "管理菜单" : "用户菜单"}>
          {groups.map((group, index) => {
            const items = nav.filter((item) => (item.group ?? "") === group);
            const groupId = `${navId}-group-${index}`;
            const expanded = groupsOpen[group] ?? false;
            return (
              <Fragment key={group}>
                {!group ? (
                  items.map(navLink)
                ) : admin ? (
                  <div
                    className={`nav-group ${items.some((item) => item.path === path) ? "nav-group-current" : ""}`}
                  >
                    <button
                      type="button"
                      className="nav-group-toggle"
                      title={rail ? group : undefined}
                      aria-label={group}
                      aria-expanded={expanded && !rail}
                      aria-controls={groupId}
                      onClick={() => {
                        if (rail) {
                          changeCollapsed(false);
                          setGroupsOpen((previous) => ({
                            ...previous,
                            [group]: true,
                          }));
                        } else
                          setGroupsOpen((previous) => ({
                            ...previous,
                            [group]: !expanded,
                          }));
                      }}
                    >
                      <Icon name={items[0]?.groupIcon ?? "layers"} size={18} />
                      <span className="nav-label">{group}</span>
                      <span
                        className={`nav-chevron ${expanded ? "expanded" : ""}`}
                        aria-hidden="true"
                      >
                        ⌄
                      </span>
                    </button>
                    <div
                      id={groupId}
                      className="nav-group-items"
                      hidden={!expanded || rail}
                    >
                      {items.map(navLink)}
                    </div>
                  </div>
                ) : (
                  <div className="nav-group">
                    <div className="nav-caption">{group}</div>
                    {items.map(navLink)}
                  </div>
                )}
              </Fragment>
            );
          })}
        </nav>
        {admin && !mobile && (
          <button
            type="button"
            className="sidebar-collapse icon-button"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={() => changeCollapsed(!collapsed)}
          >
            <span aria-hidden="true">{collapsed ? "›" : "‹"}</span>
          </button>
        )}
      </aside>
      <div className="workspace" inert={mobile && open}>
        {admin && mobile && (
          <div className="admin-mobile-brandbar">
            <a
              href={appHref("/", basePath)}
              className="brand"
              onClick={(event) => follow(event, "/")}
              aria-label={site.data?.site_name || "Xboard"}
            >
              {site.data?.logo ? (
                <img
                  className="brand-logo site-logo"
                  src={site.data.logo}
                  alt=""
                  referrerPolicy="no-referrer"
                />
              ) : (
                admin && (
                  <svg
                    className="brand-logo"
                    width="30"
                    height="30"
                    viewBox="0 0 256 256"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="16"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="m208 128-80 80M192 40 40 192" />
                  </svg>
                )
              )}
              <span className="brand-title">
                {site.data?.site_name || "Xboard"}
              </span>
            </a>
            <button
              ref={menuButton}
              type="button"
              className="icon-button"
              aria-label="打开菜单"
              aria-controls={navId}
              aria-expanded={open}
              onClick={() => setOpen(true)}
            >
              <Icon name="menu" />
            </button>
          </div>
        )}
        <header className="topbar">
          <div className="breadcrumb">
            {(!admin || !mobile) && (
              <button
                ref={menuButton}
                type="button"
                className="icon-button menu-toggle"
                aria-label={
                  mobile ? "打开菜单" : collapsed ? "展开侧栏" : "收起侧栏"
                }
                aria-controls={navId}
                aria-expanded={mobile ? open : !collapsed}
                onClick={() =>
                  mobile ? setOpen(true) : changeCollapsed(!collapsed)
                }
              >
                {admin ? (
                  <Icon name="menu" />
                ) : (
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      d={
                        (mobile ? !open : collapsed)
                          ? userControlPaths.menuCollapsed
                          : userControlPaths.menuExpanded
                      }
                    />
                  </svg>
                )}
              </button>
            )}
            {admin && !headerContent && current?.group && (
              <>
                <span className="breadcrumb-group">{current.group}</span>
                <span className="breadcrumb-group" aria-hidden="true">
                  /
                </span>
              </>
            )}
            {!admin && current && <UserNavigationIcon name={current.icon} />}
            {headerContent ?? <strong>{title}</strong>}
          </div>
          <div className="topbar-right">
            <ThemeSwitch user={!admin} />
            {!admin && (
              <button
                className="icon-button fullscreen-switch"
                type="button"
                aria-label={fullscreen ? "退出全屏" : "全屏"}
                title={fullscreen ? "退出全屏" : "全屏"}
                onClick={() => {
                  const action = document.fullscreenElement
                    ? document.exitFullscreen()
                    : document.documentElement.requestFullscreen();
                  void action.catch(() => setError("浏览器不支持全屏显示"));
                }}
              >
                <svg
                  viewBox="0 0 1024 1024"
                  width="18"
                  height="18"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    d={
                      fullscreen
                        ? userControlPaths.fullscreenExit
                        : userControlPaths.fullscreen
                    }
                  />
                </svg>
              </button>
            )}
            <button
              ref={accountTrigger}
              type="button"
              className="account-trigger"
              popoverTarget={accountId}
              aria-label="账户菜单"
              aria-expanded={accountOpen}
              aria-controls={accountId}
              onClick={(event) => {
                event.preventDefault();
                keepAccountOpen();
                positionAccount();
                const menu = accountMenu.current;
                if (
                  menu?.matches(":popover-open") &&
                  (admin || !matchMedia("(hover: hover)").matches)
                )
                  menu.hidePopover();
                else menu?.showPopover();
              }}
              onMouseEnter={() => {
                if (!admin && matchMedia("(hover: hover)").matches) {
                  keepAccountOpen();
                  positionAccount();
                  accountMenu.current?.showPopover();
                }
              }}
              onMouseLeave={scheduleAccountClose}
              onKeyDown={(event) => {
                if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
                event.preventDefault();
                positionAccount();
                accountMenu.current?.showPopover();
                const items =
                  accountMenu.current?.querySelectorAll<HTMLElement>(
                    "a, button:not(:disabled)",
                  );
                (event.key === "ArrowUp"
                  ? items?.[items.length - 1]
                  : items?.[0]
                )?.focus();
              }}
            >
              {admin ? (
                <span className="avatar">
                  {user.email.split("@")[0]?.slice(0, 2).toUpperCase()}
                </span>
              ) : (
                <svg
                  className="user-avatar"
                  viewBox="0 0 32 32"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M16 2a14 14 0 1 0 14 14A14 14 0 0 0 16 2m0 6a4.5 4.5 0 1 1-4.5 4.5A4.5 4.5 0 0 1 16 8M8.007 24.93A4.996 4.996 0 0 1 13 20h6a4.996 4.996 0 0 1 4.993 4.93a11.94 11.94 0 0 1-15.986 0" />
                </svg>
              )}
              <span className="account-email">{user.email}</span>
              <span className="account-chevron" aria-hidden="true">
                {admin ? (
                  "⌄"
                ) : (
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d={userControlPaths.chevron} />
                  </svg>
                )}
              </span>
            </button>
            <div
              ref={accountMenu}
              id={accountId}
              className="account-menu"
              popover="auto"
              role="group"
              aria-label="账户操作"
              onToggle={(event) => {
                const visible = event.currentTarget.matches(":popover-open");
                setAccountOpen(visible);
                if (visible) positionAccount();
              }}
              onMouseEnter={keepAccountOpen}
              onMouseLeave={scheduleAccountClose}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.currentTarget.hidePopover();
                  accountTrigger.current?.focus();
                  return;
                }
                if (
                  !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
                )
                  return;
                event.preventDefault();
                const items = [
                  ...event.currentTarget.querySelectorAll<HTMLElement>(
                    "a, button:not(:disabled)",
                  ),
                ];
                const index = items.indexOf(
                  document.activeElement as HTMLElement,
                );
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? items.length - 1
                      : (index +
                          (event.key === "ArrowDown" ? 1 : -1) +
                          items.length) %
                        items.length;
                items[next]?.focus();
              }}
            >
              {admin && (
                <div className="account-menu-heading">
                  <strong>
                    {admin ? user.email.split("@")[0] : "个人账户"}
                  </strong>
                  <span>{user.email}</span>
                </div>
              )}
              <a
                href={appHref(admin ? "/config/system" : "/profile", basePath)}
                onClick={(event) => {
                  follow(event, admin ? "/config/system" : "/profile");
                  if (event.defaultPrevented)
                    document.getElementById(accountId)?.hidePopover();
                }}
              >
                {admin ? (
                  <Icon name="settings" size={16} />
                ) : (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d={userNavigationPaths.users} />
                  </svg>
                )}
                {admin ? "系统设置" : "个人中心"}
              </a>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => {
                  if (admin) logout();
                  else {
                    document.getElementById(accountId)?.hidePopover();
                    setConfirmLogout(true);
                  }
                }}
              >
                {admin ? (
                  <Icon name="logout" size={16} />
                ) : (
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M19 3H5c-1.11 0-2 .89-2 2v4h2V5h14v14H5v-4H3v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2m-8.92 12.58L11.5 17l5-5l-5-5l-1.42 1.41L12.67 11H3v2h9.67z" />
                  </svg>
                )}
                {loggingOut ? "正在退出…" : admin ? "退出登录" : "登出"}
              </button>
              {error && <Alert>{error}</Alert>}
            </div>
          </div>
        </header>
        <main id="main-content" className="main-content" tabIndex={-1}>
          {children}
        </main>
      </div>
      {confirmLogout && (
        <Modal
          title="提示"
          onClose={() => {
            if (!loggingOut) setConfirmLogout(false);
          }}
        >
          <p>确认退出?</p>
          {error && <Alert>{error}</Alert>}
          <div className="modal-actions">
            <Button
              variant="secondary"
              disabled={loggingOut}
              onClick={() => setConfirmLogout(false)}
            >
              取消
            </Button>
            <Button loading={loggingOut} onClick={logout}>
              确认
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function AuthScreen({
  admin = false,
  onAuthenticated,
  initialNotice = "",
}: {
  initialNotice?: string;
  admin?: boolean;
  onAuthenticated: (user: UserProfile) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const config = useQuery<SiteConfig>("/api/v1/guest/comm/config");
  useEffect(() => {
    if (!admin)
      document.title = `登录页 | ${config.data?.site_name || "Xboard"}`;
  }, [admin, config.data?.site_name]);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    if (!admin && (!email || !password)) {
      setError("请输入用户名和密码");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api.post<{ user: UserProfile; is_admin: boolean }>(
        PASSPORT + "/login",
        {
          email,
          password,
        },
      );
      if (admin && !result.is_admin) {
        await api.post(USER + "/logout");
        throw new Error("此账户没有管理权限，请使用管理员账户登录。");
      }
      onAuthenticated(result.user);
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const brand = config.data?.logo ? (
    <img
      className="auth-logo site-logo"
      src={config.data.logo}
      alt={config.data.site_name || "Xboard"}
      referrerPolicy="no-referrer"
    />
  ) : (
    <h1 className="auth-site-name">{config.data?.site_name || "Xboard"}</h1>
  );
  return (
    <div className={`auth-layout ${admin ? "admin-auth" : "user-auth"}`}>
      <div className="auth-container">
        {admin && <header className="auth-brand">{brand}</header>}
        <section
          className="auth-panel"
          aria-label={admin ? "管理面板登录" : "用户登录"}
        >
          <div className="auth-form">
            <div className="auth-heading">
              {admin ? (
                <>
                  <h2>登录</h2>
                  <p>请输入您的邮箱和密码登录系统</p>
                </>
              ) : (
                <>
                  {brand}
                  <p
                    className="auth-description"
                    aria-hidden={!config.data?.site_description}
                  >
                    {config.data?.site_description || "\u00a0"}
                  </p>
                </>
              )}
            </div>
            <form
              noValidate={!admin}
              onSubmit={(event) => {
                void submit(event);
              }}
              className="stack"
            >
              {error && <Alert>{error}</Alert>}
              {initialNotice && <Alert kind="success">{initialNotice}</Alert>}
              <Field label="邮箱地址">
                <Input
                  name="email"
                  type="email"
                  placeholder={admin ? "name@example.com" : "邮箱"}
                  autoComplete="email"
                  autoFocus={!admin}
                  required
                  maxLength={254}
                />
              </Field>
              <Field label="密码">
                <Input
                  name="password"
                  type="password"
                  placeholder={admin ? "请输入密码" : "密码"}
                  autoComplete="current-password"
                  minLength={1}
                  maxLength={128}
                  required
                />
              </Field>
              <Button loading={busy} type="submit" className="full-width">
                {!admin && !busy && (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 32 32"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M26 30H14a2 2 0 0 1-2-2v-3h2v3h12V4H14v3h-2V4a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v24a2 2 0 0 1-2 2" />
                    <path d="M14.59 20.59L18.17 17H4v-2h14.17l-3.58-3.59L16 10l6 6l-6 6z" />
                  </svg>
                )}
                {admin ? "登录" : "登入"}
              </Button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}

export function TrafficChart({ data }: { data: TrafficDay[] }) {
  const sorted = [...data].sort((a, b) => a.day - b.day).slice(-14),
    max = Math.max(1, ...sorted.map((d) => d.u + d.d));
  if (!sorted.length)
    return (
      <Empty
        title="还没有流量记录"
        description="开始使用订阅后，每日流量会显示在这里。"
      />
    );
  return (
    <div className="traffic-chart">
      <div className="chart-legend">
        <span>
          <i />
          下载
        </span>
        <span>
          <i />
          上传
        </span>
      </div>
      <div className="chart-bars">
        {sorted.map((d) => (
          <div
            key={d.day}
            className="chart-column"
            title={`${date(d.day)} · 上传 ${bytes(d.u)} / 下载 ${bytes(d.d)}`}
          >
            <div className="chart-track">
              <div
                className="chart-bar"
                style={{ height: `${Math.max(1, ((d.u + d.d) / max) * 100)}%` }}
              >
                <div
                  className="chart-upload"
                  style={{ height: `${(d.u / Math.max(1, d.u + d.d)) * 100}%` }}
                />
              </div>
            </div>
            <small>
              {new Date(d.day * 1000).getUTCMonth() + 1}/
              {new Date(d.day * 1000).getUTCDate()}
            </small>
          </div>
        ))}
      </div>
    </div>
  );
}
