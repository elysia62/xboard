import { Button, Field, Input } from "@xboard/ui";
import type { NodeRoute, RateTimeRange } from "@xboard/contracts";

export function NodeRoutesFields({
  routes,
  selected,
  onRoutes,
  disabled,
}: {
  routes: NodeRoute[];
  selected: number[];
  onRoutes: (value: number[]) => void;
  disabled: boolean;
}) {
  return (
    <div className="stack">
      <Field label="路由组">
        <select
          aria-label="添加服务端路由"
          value=""
          disabled={disabled || selected.length >= 100}
          onChange={(e) => {
            if (e.target.value) onRoutes([...selected, Number(e.target.value)]);
          }}
        >
          <option value="">选择路由组</option>
          {routes
            .filter((r) => !selected.includes(r.id))
            .map((route) => (
              <option key={route.id} value={route.id}>
                {route.remarks} · {route.action}
              </option>
            ))}
        </select>
      </Field>
      {selected.map((routeId, index) => (
        <div className="row-wrap" key={routeId}>
          <span>
            {index + 1}.{" "}
            {routes.find((r) => r.id === routeId)?.remarks ??
              `未找到规则 #${routeId}`}
          </span>
          <Button
            variant="ghost"
            disabled={disabled || index === 0}
            onClick={() => {
              const next = [...selected];
              [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
              onRoutes(next);
            }}
          >
            上移
          </Button>
          <Button
            variant="ghost"
            disabled={disabled}
            onClick={() => onRoutes(selected.filter((id) => id !== routeId))}
          >
            移除
          </Button>
        </div>
      ))}
    </div>
  );
}

export function DynamicRateFields({
  enabled,
  onEnabled,
  ranges,
  onRanges,
  disabled,
}: {
  enabled: boolean;
  onEnabled: (value: boolean) => void;
  ranges: RateTimeRange[];
  onRanges: (value: RateTimeRange[]) => void;
  disabled: boolean;
}) {
  const update = (index: number, patch: Partial<RateTimeRange>) =>
    onRanges(
      ranges.map((range, i) => (i === index ? { ...range, ...patch } : range)),
    );
  return (
    <div className="stack server-dynamic-rate">
      <label className="server-setting-toggle">
        <span>
          <span>启用动态倍率</span>
          <small className="muted">根据时间段设置不同的倍率乘数</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label="启用动态倍率"
          className="admin-status-switch"
          checked={enabled}
          disabled={disabled}
          onChange={(e) => onEnabled(e.target.checked)}
        />
      </label>
      {enabled && (
        <div className="stack server-dynamic-rules">
          <div className="row-between">
            <h4>时间段规则（UTC）</h4>
            <Button
              variant="secondary"
              disabled={disabled || ranges.length >= 24}
              onClick={() =>
                onRanges([
                  ...ranges,
                  { start: "00:00", end: "24:00", rate_bps: 10000 },
                ])
              }
            >
              添加规则
            </Button>
          </div>
          {!ranges.length && (
            <p className="tiny muted">暂无规则，点击上方按钮添加</p>
          )}
          {ranges.map((range, index) => (
            <section
              className="stack server-rate-rule"
              aria-label={`规则 ${index + 1}`}
              key={index}
            >
              <div className="row-between">
                <h4>规则 {index + 1}</h4>
                <Button
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => onRanges(ranges.filter((_, i) => i !== index))}
                >
                  删除规则
                </Button>
              </div>
              <div className="server-rate-fields">
                <Field label="开始时间">
                  <Input
                    type="time"
                    value={range.start}
                    disabled={disabled}
                    required
                    onChange={(e) => update(index, { start: e.target.value })}
                  />
                </Field>
                <Field label="结束时间">
                  <Input
                    value={range.end}
                    placeholder="24:00"
                    pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00"
                    disabled={disabled}
                    required
                    onChange={(e) => update(index, { end: e.target.value })}
                  />
                </Field>
                <Field label="倍率乘数">
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.0001"
                    value={range.rate_bps / 10000}
                    disabled={disabled}
                    required
                    onChange={(e) =>
                      update(index, {
                        rate_bps: Math.round(Number(e.target.value) * 10000),
                      })
                    }
                  />
                </Field>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
