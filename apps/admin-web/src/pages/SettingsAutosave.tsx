import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, messageOf } from "@xboard/ui";

export function useSettingsAutosave() {
  type Write = () => Promise<void>;
  const queue = useRef(new Map<string, Write>());
  const validations = useRef(new Map<string, string>());
  const running = useRef(false);
  const mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [retryable, setRetryable] = useState(false);
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (running.current || !queue.current.size) return;
    running.current = true;
    try {
      // Changes made during a request are drained after it finishes, in order.
      for (const [key, write] of queue.current) {
        queue.current.delete(key);
        try {
          await write();
        } catch (cause) {
          if (queue.current.has(key)) continue;
          if (validations.current.has(key)) continue;
          queue.current.set(key, write);
          throw cause;
        }
      }
      if (mounted.current) {
        const invalid = validations.current.values().next().value;
        setError(invalid ?? "");
        setStatus(invalid ? "" : "已自动保存");
        setRetryable(false);
      }
    } catch (cause) {
      if (mounted.current) {
        setStatus("");
        setError(messageOf(cause));
        setRetryable(true);
      }
    } finally {
      running.current = false;
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void flush();
    };
  }, [flush]);
  const change = (key: string, write: Write | null, validation = "") => {
    clearTimeout(timer.current);
    queue.current.delete(key);
    validations.current.delete(key);
    if (write) queue.current.set(key, write);
    else if (validation) validations.current.set(key, validation);
    setError(validations.current.values().next().value ?? "");
    setRetryable(false);
    setStatus(write ? "保存中..." : "");
    if (queue.current.size) timer.current = setTimeout(() => void flush(), 650);
  };
  return { change, flush, status, error, retryable };
}
export function SettingsSaveStatus({
  state,
}: {
  state: ReturnType<typeof useSettingsAutosave>;
}) {
  return state.error ? (
    <div className="row-wrap">
      <Alert>{state.error}</Alert>
      {state.retryable && (
        <Button variant="secondary" onClick={() => void state.flush()}>
          重试
        </Button>
      )}
    </div>
  ) : (
    <span role="status" className="muted tiny">
      {state.status}
    </span>
  );
}
