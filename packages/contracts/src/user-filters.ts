import { z } from "./validation";

const comparison = z.enum(["eq", "gt", "lt"]);
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const identifier = integer.min(1).max(2147483647);

export const userFilterInput = z.discriminatedUnion("field", [
  z.strictObject({
    field: z.literal("email"),
    operator: z.enum(["contains", "eq"]),
    value: z.string().trim().min(1).max(254),
  }),
  z.strictObject({
    field: z.literal("remarks"),
    operator: z.enum(["contains", "eq"]),
    value: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    field: z.literal("id"),
    operator: comparison,
    value: identifier,
  }),
  z.strictObject({
    field: z.literal("plan_id"),
    operator: z.literal("eq"),
    value: identifier,
  }),
  z.strictObject({
    field: z.literal("transfer_enable"),
    operator: comparison,
    value: integer,
  }),
  z.strictObject({
    field: z.literal("total_used"),
    operator: comparison,
    value: integer,
  }),
  z.strictObject({
    field: z.literal("online_count"),
    operator: comparison,
    value: integer,
  }),
  z.strictObject({
    field: z.literal("expired_at"),
    operator: comparison,
    value: integer.max(253402300799),
  }),
  z.strictObject({
    field: z.literal("uuid"),
    operator: z.literal("eq"),
    value: z.string().min(1).max(128),
  }),
  z.strictObject({
    field: z.literal("token"),
    operator: z.literal("eq"),
    value: z.string().min(1).max(256),
  }),
  z.strictObject({
    field: z.literal("banned"),
    operator: z.literal("eq"),
    value: z.union([z.literal(0), z.literal(1)]),
  }),
  z.strictObject({
    field: z.literal("is_admin"),
    operator: z.literal("eq"),
    value: z.union([z.literal(0), z.literal(1)]),
  }),
]);
export const userFiltersInput = z.array(userFilterInput).max(10);
export type UserFilter = z.infer<typeof userFilterInput>;
