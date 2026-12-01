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
export const notificationPreferencesInput = z.strictObject({
  revision,
  remind_expire: z.boolean(),
  remind_traffic: z.boolean(),
  announcements: z.boolean(),
});
export interface NotificationPreferences {
  revision: number;
  remind_expire: boolean;
  remind_traffic: boolean;
  announcements: boolean;
  email_verified: boolean;
  mail_available: boolean;
}
export const mailCampaignInput = z
  .strictObject({
    request_id: requestId,
    subject: z
      .string()
      .trim()
      .min(1)
      .max(150)
      .refine((value) => !/[\r\n\p{Cc}]/u.test(value)),
    content: z.string().trim().min(1).max(8000),
    audience: z.enum(["all", "active", "selected"]),
    user_ids: z.array(userId).max(200).default([]),
  })
  .superRefine((value, context) => {
    if (
      (value.audience === "selected") !== value.user_ids.length > 0 ||
      new Set(value.user_ids).size !== value.user_ids.length
    )
      context.addIssue({
        code: "custom",
        message: "指定用户时需要 1–200 个唯一用户编号；其它范围不能指定编号",
      });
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
export interface MailCampaign {
  id: string;
  subject: string;
  audience: "all" | "active" | "selected";
  state: "queued" | "completed" | "cancelled";
  created_at: number;
  completed_at: number | null;
  cursor: number;
  recipient_count: number;
  pending: number;
  sent: number;
  failed: number;
  expired: number;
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
