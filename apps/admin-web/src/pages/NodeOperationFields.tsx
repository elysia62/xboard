import { Button, Field, Input } from "@xboard/ui";
import type { NodeRoute, RateTimeRange } from "@xboard/contracts";

export function NodeOperationFields({
  routes,
  selected,
  onRoutes,
  enabled,
  onEnabled,
  ranges,
  onRanges,
  disabled,
}: {
  routes: NodeRoute[];
  selected: number[];
  onRoutes: (value: number[]) => void;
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
    <div className="stack">
      <Field
        label="服务端路由"
        hint="按以下列表顺序下发。子节点继承父节点规则；每条规则的匹配语法需由节点内核支持。"
      >
        <select
          aria-label="添加服务端路由"
          value=""
          disabled={disabled || selected.length >= 100}
          onChange={(e) => {
            if (e.target.value) onRoutes([...selected, Number(e.target.value)]);
          }}
        >
          <option value="">选择要绑定的规则…</option>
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
      {!selected.length && <p className="tiny muted">未绑定服务端路由。</p>}
      <label className="checkbox">
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={(e) => onEnabled(e.target.checked)}
        />
        启用 UTC 时段倍率
      </label>
      <p className="tiny muted">
        未匹配时间使用基础倍率。开始包含、结束不包含；跨午夜请拆成两段，时段不可重叠。按服务端收到流量批次的
        UTC 时间计算，同一批次重试不会重复扣量。
      </p>
      {enabled && (
        <>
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
                  删除时段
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
              添加时段
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
