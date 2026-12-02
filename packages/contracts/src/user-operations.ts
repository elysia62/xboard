import { z } from "./validation";

const userId = z.number().int().min(1).max(2147483647);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const requestId = z.uuid();
const note = z.string().trim().min(5).max(500);
const target = z.strictObject({ id: userId, config_version: revision });
export const generateUsersInput = z
  .strictObject({
    request_id: requestId.optional(),
    email_prefix: z.string().trim().toLowerCase().max(64).default(""),
    email_suffix: z.string().trim().toLowerCase().min(1).max(63),
    password: z
      .string()
      .max(128)
      .refine((value) => new TextEncoder().encode(value).length <= 128)
      .optional(),
    expired_at: z
      .number()
      .int()
      .min(0)
      .max(253402300799)
      .nullable()
      .default(null),
    plan_id: userId.nullable().default(null),
    generate_count: z.number().int().min(1).max(500).nullable().default(null),
    download_csv: z.boolean().default(false),
  })
  .superRefine((input, ctx) => {
    if (!input.email_prefix && !input.generate_count)
      ctx.addIssue({ code: "custom", message: "请填写邮箱帐号或生成数量" });
    const prefix = input.email_prefix
      ? input.email_prefix +
        (input.generate_count ? "_" + input.generate_count : "")
      : "xxxxxx";
    if (
      !z
        .email()
        .max(64)
        .safeParse(prefix + "@" + input.email_suffix).success
    )
      ctx.addIssue({
        code: "custom",
        message: "生成的邮箱格式无效或超过 64 个字符",
      });
  });
export const batchUpdateUsersInput = z.strictObject({
  request_id: requestId,
  users: z
    .array(target)
    .min(1)
    .max(50)
    .refine(
      (values) =>
        new Set(values.map((value) => value.id)).size === values.length,
      "用户不能重复",
    ),
  banned: z.boolean(),
  note,
});
export const singleUserOperationInput = z.strictObject({
  request_id: requestId,
  ...target.shape,
  note,
});
export interface UserOperationResult {
  user_ids: number[];
  replayed: boolean;
}
export interface TrafficRank {
  id: number;
  name: string;
  u: number;
  d: number;
  raw_u: number;
  raw_d: number;
  raw_total: number;
  total: number;
}
export interface TrafficStatistics {
  start: string;
  end: string;
  kind: "user" | "node";
  page: number;
  rows: TrafficRank[];
  days: Array<{ day: number; u: number; d: number }>;
}
