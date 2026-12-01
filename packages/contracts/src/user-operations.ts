import { z } from "./validation";

const userId = z.number().int().min(1).max(2147483647);
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const requestId = z.uuid();
const note = z.string().trim().min(5).max(500);
const target = z.strictObject({ id: userId, config_version: revision });
export const batchCreateUsersInput = z.strictObject({
  request_id: requestId,
  emails: z
    .array(z.string().trim().toLowerCase().pipe(z.email().max(254)))
    .min(1)
    .max(10)
    .refine((values) => new Set(values).size === values.length, "邮箱不能重复"),
  note,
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
export interface CreatedUser {
  id: number;
  email: string;
  password?: string;
}
export interface BatchCreateUsersResult {
  users: CreatedUser[];
  credentials_available: boolean;
  replayed: boolean;
}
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
