import { useCallback, useEffect, useRef, useState } from "react";
import { api, USER, type Notice } from "@xboard/api-client";
import { Button, Modal, NoticeContent, date } from "@xboard/ui";

type Dismissal = { id: number; revision: number };
const MAX_DISMISSALS = 100;
function readDismissed(key: string): Dismissal[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 20000) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(-MAX_DISMISSALS)
      .filter(
        (value): value is Dismissal =>
          typeof value === "object" &&
          value !== null &&
          Number.isSafeInteger(value.id) &&
          value.id > 0 &&
          Number.isSafeInteger(value.revision) &&
          value.revision > 0,
      )
      .map(({ id, revision }) => ({ id, revision }));
  } catch {
    return [];
  }
}

export function NoticePopups({
  userId,
  path,
}: {
  userId: number;
  path: string;
}) {
  const storageKey = "xboard:notice-dismissed:v1:" + userId;
  const [dismissed, setDismissed] = useState(() => readDismissed(storageKey));
  const [notices, setNotices] = useState<Notice[]>([]),
    [loading, setLoading] = useState(false);
  const inFlight = useRef<AbortController | null>(null),
    lastStart = useRef(0),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    mounted = useRef(true);
  const refresh = useCallback(() => {
    if (
      !mounted.current ||
      document.visibilityState !== "visible" ||
      inFlight.current
    )
      return;
    clearTimeout(timer.current);
    const delay = 5000 - (Date.now() - lastStart.current);
    const fetchCurrent = () => {
      if (
        !mounted.current ||
        document.visibilityState !== "visible" ||
        inFlight.current
      )
        return;
      const controller = new AbortController();
      inFlight.current = controller;
      lastStart.current = Date.now();
      setLoading(true);
      void api
        .get<Notice[]>(
          USER + "/notice/fetch?popup=1&viewer_id=" + userId,
          controller.signal,
        )
        .then((rows) => {
          if (mounted.current && !controller.signal.aborted) setNotices(rows);
        })
        .catch(() => {
          // A failed authorization/revalidation must not leave an old popup actionable.
          if (mounted.current && !controller.signal.aborted) setNotices([]);
        })
        .finally(() => {
          if (inFlight.current === controller) inFlight.current = null;
          if (mounted.current && !controller.signal.aborted) setLoading(false);
        });
    };
    if (delay > 0) timer.current = setTimeout(fetchCurrent, delay);
    else fetchCurrent();
  }, [userId]);
  useEffect(() => {
    mounted.current = true;
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
      else {
        clearTimeout(timer.current);
        inFlight.current?.abort();
        inFlight.current = null;
        setLoading(false);
        setNotices([]);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey) setDismissed(readDismissed(storageKey));
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("storage", onStorage);
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      inFlight.current?.abort();
      inFlight.current = null;
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh, storageKey]);
  useEffect(() => {
    refresh();
  }, [path, refresh]);
  const current = notices.find(
    (notice) =>
      !dismissed.some(
        (value) => value.id === notice.id && value.revision === notice.revision,
      ),
  );
  const currentId = current?.id;
  useEffect(() => {
    if (currentId === undefined) return;
    const poll = setInterval(refresh, 30000);
    return () => clearInterval(poll);
  }, [currentId, refresh]);
  const dismiss = () => {
    if (!current || loading) return;
    const combined = [...readDismissed(storageKey), ...dismissed];
    const byId = new Map(combined.map((item) => [item.id, item]));
    byId.delete(current.id);
    byId.set(current.id, { id: current.id, revision: current.revision });
    const next = [...byId.values()].slice(-MAX_DISMISSALS);
    setDismissed(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Privacy mode/storage exhaustion keeps dismissals for this mounted session. */
    }
  };
  if (!current) return null;
  return (
    <Modal
      key={current.id + ":" + current.revision}
      title={current.title}
      wide
      onClose={dismiss}
    >
      <p className="tiny muted">站点提醒 · {date(current.created_at, true)}</p>
      <NoticeContent notice={current} />
      <div className="modal-actions">
        <Button disabled={loading} onClick={dismiss}>
          知道了
        </Button>
      </div>
    </Modal>
  );
}
