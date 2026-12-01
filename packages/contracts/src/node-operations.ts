import { z } from "./validation";

const identifier = z.number().int().min(1).max(2147483647);
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/\p{Cc}/u.test(v), "不可包含控制字符");
const time = z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
export const rateTimeRange = z
  .object({
    start: time,
    end: z.union([time, z.literal("24:00")]),
    rate_bps: z.number().int().min(0).max(1000000),
  })
  .strict()
  .refine((v) => v.start < v.end, "时段结束必须晚于开始；跨午夜请拆成两段");
export const rateTimeRanges = z
  .array(rateTimeRange)
  .max(24)
  .superRefine((ranges, ctx) => {
    const sorted = [...ranges].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.start < sorted[i - 1]!.end)
        ctx.addIssue({ code: "custom", message: "倍率时段不能重叠" });
    }
  });
// Optional fields preserve configuration when a legacy client edits a node.
export const nodeOperationFields = {
  revision: identifier.optional(),
  request_id: z.uuid().optional(),
  parent_id: identifier.nullable().optional(),
  parent_revision: identifier.optional(),
  route_ids: z
    .array(identifier)
    .max(100)
    .refine((v) => new Set(v).size === v.length, "路由不能重复")
    .optional(),
  rate_time_enable: z.boolean().optional(),
  rate_time_ranges: rateTimeRanges.optional(),
};
export const nodeRouteInput = z
  .object({
    id: identifier.optional(),
    revision: identifier.optional(),
    request_id: z.uuid(),
    remarks: text(200),
    match: z
      .array(text(500))
      .min(1)
      .max(100)
      .refine((v) => new Set(v).size === v.length, "匹配条件不能重复"),
    action: z.enum(["block", "direct", "dns", "proxy"]),
    action_value: text(2000).nullable().default(null),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.id && !v.revision)
      ctx.addIssue({
        code: "custom",
        path: ["revision"],
        message: "修改路由需要版本号",
      });
    if (
      (v.action === "dns" || v.action === "proxy") !==
      (v.action_value !== null)
    )
      ctx.addIssue({
        code: "custom",
        path: ["action_value"],
        message: "DNS / 代理需要目标值，阻断 / 直连不接受目标值",
      });
  });
export const revisionTarget = z
  .object({ id: identifier, revision: identifier })
  .strict();
export const operationTarget = revisionTarget.extend({ request_id: z.uuid() });
export const nodeTrafficTarget = revisionTarget.extend({
  traffic_revision: z
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER - 1),
});
export const nodeTrafficResetInput = nodeTrafficTarget.extend({
  request_id: z.uuid(),
});
export const nodeTrafficBatchResetInput = z.strictObject({
  request_id: z.uuid(),
  nodes: z
    .array(nodeTrafficTarget)
    .min(1)
    .max(100)
    .refine(
      (nodes) => new Set(nodes.map((node) => node.id)).size === nodes.length,
      "节点不能重复",
    ),
});
export const nodeBatchInput = z
  .object({
    request_id: z.uuid(),
    nodes: z
      .array(
        revisionTarget.extend({
          sort: z.number().int().min(0).max(2147483647).optional(),
        }),
      )
      .min(1)
      .max(100)
      .refine(
        (v) => new Set(v.map((n) => n.id)).size === v.length,
        "节点不能重复",
      ),
    enabled: z.boolean().optional(),
    show: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.enabled !== undefined ||
      v.show !== undefined ||
      v.nodes.some((n) => n.sort !== undefined),
    "请选择需要修改的字段",
  );
export type RateTimeRange = z.infer<typeof rateTimeRange>;
export interface NodeRoute {
  id: number;
  remarks: string;
  match: string[];
  action: "block" | "direct" | "dns" | "proxy";
  action_value: string | null;
  revision: number;
  nodes_count: number;
  updated_at: number;
}
/** Half-open UTC windows; a retry is billed only by its first committed report. */
export function effectiveRate(
  base: number,
  enabled: boolean | number,
  ranges: RateTimeRange[],
  unix: number,
): number {
  if (!enabled) return base;
  const minute = new Date(unix * 1000).toISOString().slice(11, 16);
  return (
    ranges.find((range) => minute >= range.start && minute < range.end)
      ?.rate_bps ?? base
  );
}
