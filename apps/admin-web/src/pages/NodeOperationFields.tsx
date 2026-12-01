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
      <Field label="路由组" hint="按所选顺序匹配，子节点继承父节点规则。">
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
      {!selected.length && <p className="tiny muted">未选择路由组</p>}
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
        <>
          <p className="tiny muted">
            按 UTC 时间生效，未匹配时使用基础倍率。跨午夜请拆分规则。
          </p>
          {ranges.map((range, index) => (
            <div className="form-grid" key={index}>
              <Field label={`时段 ${index + 1} 开始（UTC）`}>
                <Input
                  type="time"
                  value={range.start}
                  disabled={disabled}
                  required
                  onChange={(e) => update(index, { start: e.target.value })}
                />
              </Field>
              <Field
                label={`时段 ${index + 1} 结束（UTC）`}
                hint="可填写 24:00 作为当天结束。"
              >
                <Input
                  value={range.end}
                  placeholder="24:00"
                  pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00"
                  disabled={disabled}
                  required
                  onChange={(e) => update(index, { end: e.target.value })}
                />
              </Field>
              <Field label={`时段 ${index + 1} 倍率`}>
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
              <div className="modal-actions">
                <Button
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => onRanges(ranges.filter((_, i) => i !== index))}
                >
                  删除规则
                </Button>
              </div>
            </div>
          ))}
          <div>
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
        </>
      )}
    </div>
  );
}
