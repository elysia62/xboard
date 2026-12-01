import { z } from "zod";
import type { Env } from "../env";
import { ApiError, db } from "../lib";

const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    "请填写完整邮箱域名，不含 @、协议、路径、通配符或末尾的点",
  );
export const registrationConfigFields = {
  email_whitelist_enable: z.boolean().optional(),
  email_whitelist_suffix: z
    .array(domain)
    .max(100)
    .transform((v) => [...new Set(v)])
    .optional(),
};
interface PolicyRow {
  revision: number;
  registration_open: number;
  email_whitelist_enable: number;
  email_whitelist_suffix: string;
  email_verify_required: number | null;
}
export interface RegistrationPolicy {
  revision: number;
  registration_open: boolean;
  email_whitelist_enable: boolean;
  email_whitelist_suffix: string[];
  email_verify_required: boolean;
}
/** Authorization uses a current D1 snapshot, with its revision rechecked at commit. */
export async function registrationPolicy(
  env: Env,
): Promise<RegistrationPolicy> {
  const row = await db(env).first<PolicyRow>(
    "SELECT * FROM registration_policy_live",
  );
  if (!row)
    throw new ApiError(503, "注册配置暂不可用", "registration_unavailable");
  return {
    revision: row.revision,
    registration_open: row.registration_open === 1,
    email_whitelist_enable: row.email_whitelist_enable === 1,
    email_whitelist_suffix: z
      .array(domain)
      .parse(JSON.parse(row.email_whitelist_suffix)),
    email_verify_required:
      row.email_verify_required === null
        ? env.EMAIL_VERIFY_REQUIRED === "true"
        : row.email_verify_required === 1,
  };
}
export async function validateRegistration(
  env: Env,
  email: string,
): Promise<RegistrationPolicy> {
  const policy = await registrationPolicy(env);
  if (!policy.registration_open)
    throw new ApiError(403, "暂未开放注册", "registration_closed");
  if (
    policy.email_whitelist_enable &&
    !policy.email_whitelist_suffix.includes(
      email.slice(email.lastIndexOf("@") + 1).toLowerCase(),
    )
  )
    throw new ApiError(
      422,
      "该邮箱域名不在允许注册的名单中",
      "registration_email_domain",
    );
  return policy;
}
/** Committed with the user insertion and optional one-time email-code claim. */
export function registrationStatement(
  env: Env,
  uuid: string,
  policy: RegistrationPolicy,
) {
  return db(env).statement(
    "INSERT INTO account_registration(user_id,expected_revision,verification_required) SELECT id,?,? FROM v2_user WHERE uuid=?",
    [policy.revision, Number(policy.email_verify_required), uuid],
  );
}
export function registrationFailure(error: unknown): never {
  const text = String(error);
  const failures = [
    ["registration_policy_changed", 409, "注册设置已更新，请刷新页面后重试"],
    ["registration_closed", 403, "暂未开放注册"],
    ["registration_email_domain", 422, "该邮箱域名不在允许注册的名单中"],
    ["registration_email_unverified", 422, "请完成邮箱验证后注册"],
    ["registration_account_changed", 409, "账户状态已变化，请刷新页面后重试"],
  ] as const;
  for (const [code, status, message] of failures)
    if (text.includes(code)) throw new ApiError(status, message, code);
  if (text.includes("UNIQUE constraint failed: v2_user.email"))
    throw new ApiError(409, "该邮箱已注册", "email_exists");
  throw error;
}
export async function publicRegistration(env: Env) {
  const { revision: _, ...policy } = await registrationPolicy(env);
  return {
    ...policy,
    email_whitelist_suffix: policy.email_whitelist_enable
      ? policy.email_whitelist_suffix
      : [],
  };
}
type RegistrationConfig = z.output<
  z.ZodObject<typeof registrationConfigFields>
>;
export async function validatedRegistrationConfig(
  env: Env,
  input: RegistrationConfig,
) {
  const existing = await registrationPolicy(env);
  const merged = {
    email_whitelist_enable:
      input.email_whitelist_enable ?? existing.email_whitelist_enable,
    email_whitelist_suffix:
      input.email_whitelist_suffix ?? existing.email_whitelist_suffix,
  };
  if (merged.email_whitelist_enable && !merged.email_whitelist_suffix.length)
    throw new ApiError(422, "启用邮箱白名单时至少填写一个完整域名");
  return merged;
}
