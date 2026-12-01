import { emailAddress } from "@xboard/contracts";
import { hash_password } from "@xboard/wasm/worker";
import type { Env } from "../env";
import { ApiError, constantEqual, db, digest, randomToken } from "../lib";

export function reservedAdministratorEmail(env: Env): string | null {
  if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) return null;
  const result = emailAddress.safeParse(env.ADMIN_EMAIL);
  return result.success ? result.data : null;
}
/** Runtime secrets seed the first administrator once; they are never a second login credential. */
export async function bootstrapAdministrator(
  env: Env,
  email: string,
  password: string,
): Promise<void> {
  if (reservedAdministratorEmail(env) !== email) return;
  const d = db(env);
  if (await d.first("SELECT id FROM v2_user WHERE is_admin=1 LIMIT 1")) return;
  if (
    await d.first(
      "SELECT id FROM audit_log WHERE action='system.bootstrap_admin' LIMIT 1",
    )
  )
    return;
  const secret = env.ADMIN_PASSWORD!;
  if (!constantEqual(await digest(password), await digest(secret))) return;
  if (secret.length < 12 || new TextEncoder().encode(secret).length > 128)
    throw new ApiError(
      503,
      "管理员初始化密码不符合长度要求，请检查运行时 Secret",
      "bootstrap_configuration",
    );
  const existing = await d.first<{ is_admin: number }>(
    "SELECT is_admin FROM v2_user WHERE email=?",
    [email],
  );
  if (existing?.is_admin) return; // Another initial login may have completed while hashing the secret.
  if (existing)
    throw new ApiError(
      409,
      "初始化邮箱已被现有账户使用，请通过运维工具处理",
      "bootstrap_email_exists",
    );
  const hash = hash_password(
    secret,
    crypto.getRandomValues(new Uint8Array(16)),
  );
  const uuid = crypto.randomUUID();
  await d.batch([
    // Recheck inside the transaction: simultaneous first logins create at most one admin.
    d.statement(
      `INSERT INTO v2_user(email,password,uuid,token,is_admin,email_verified_at)
      SELECT ?,?,?,?,1,unixepoch()
      WHERE NOT EXISTS(SELECT 1 FROM v2_user WHERE is_admin=1)
        AND NOT EXISTS(SELECT 1 FROM v2_user WHERE email=?)
        AND NOT EXISTS(SELECT 1 FROM audit_log WHERE action='system.bootstrap_admin')`,
      [email, hash, uuid, randomToken(), email],
    ),
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target) SELECT id,'system.bootstrap_admin',CAST(id AS TEXT) FROM v2_user WHERE uuid=? AND is_admin=1",
      [uuid],
    ),
  ]);
}
