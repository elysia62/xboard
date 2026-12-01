import { z } from "zod";
import type { Env } from "../env";
import { notificationCanSend } from "./notifications";
import { ApiError, constantEqual, db, digest, now, setting } from "../lib";

export type EmailPurpose = "register" | "reset_password" | "verify_email";
export const EMAIL_CODE_TTL = 600;
const CODE_ATTEMPTS = 5;

export async function verificationRequired(env: Env): Promise<boolean> {
  return setting(
    env,
    "email_verify_required",
    env.EMAIL_VERIFY_REQUIRED === "true",
  );
}

export function mailAvailable(env: Env): boolean {
  return (
    env.ENVIRONMENT === "development" ||
    Boolean(env.RESEND_API_KEY && validSender(env.MAIL_FROM))
  );
}

function validSender(from: string | undefined): boolean {
  if (!from || from.length > 320 || /[\r\n]/.test(from)) return false;
  const address = from.match(/<([^<>]+)>$/)?.[1] ?? from;
  return z.email().safeParse(address).success;
}

export function notificationSender(env: Env): string {
  return validSender(env.MAIL_FROM)
    ? env.MAIL_FROM!
    : "Xboard Local <local@example.test>";
}

function verificationCode(): string {
  // Rejection sampling avoids modulo bias while retaining a numeric, pasteable code.
  let code = "";
  while (code.length < 12) {
    for (const byte of crypto.getRandomValues(new Uint8Array(24))) {
      if (byte < 250) code += String(byte % 10);
      if (code.length === 12) break;
    }
  }
  return code;
}

export function codeDigest(
  id: string,
  email: string,
  purpose: EmailPurpose,
  code: string,
): Promise<string> {
  return digest(JSON.stringify(["email-code-v1", id, email, purpose, code]));
}

async function attemptLimit(
  env: Env,
  label: string,
  maximum: number,
  duration: number,
): Promise<boolean> {
  const time = now();
  const row = await db(env).first<{ attempts: number }>(
    `INSERT INTO login_attempts(bucket,attempts,expires_at) VALUES(?,1,?)
     ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END,
       expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING attempts`,
    [await digest(label), time + duration, time, time],
  );
  return (row?.attempts ?? maximum + 1) <= maximum;
}

/** Returns the same public result for eligible, unknown, banned and cooldown accounts. */
export async function queueVerification(
  env: Env,
  email: string,
  purpose: EmailPurpose,
  ip: string,
  confirmedUserId?: number,
): Promise<void> {
  if (!mailAvailable(env))
    throw new ApiError(503, "邮件服务尚未配置", "mail_unavailable");
  if (!(await attemptLimit(env, "mail-ip:" + ip, 10, 900)))
    throw new ApiError(429, "邮件请求过于频繁，请稍后再试");
  if (!(await attemptLimit(env, "mail-email:" + email, 5, 3600))) return;
  const d = db(env),
    time = now();
  const bucket = await digest("mail-cooldown:" + email + ":" + purpose);
  const acquired = await d.first<{ bucket: string }>(
    `INSERT INTO email_send_cooldown(bucket,next_at) VALUES(?,?)
     ON CONFLICT(bucket) DO UPDATE SET next_at=excluded.next_at WHERE next_at<=? RETURNING bucket`,
    [bucket, time + 60, time],
  );
  if (!acquired) return;
  const account = await d.first<{
    id: number;
    banned: number;
    email_verified_at: number | null;
  }>("SELECT id,banned,email_verified_at FROM v2_user WHERE email=?", [email]);
  const eligible =
    purpose === "register"
      ? !account && (await setting(env, "registration_open", true))
      : Boolean(
          account &&
          !account.banned &&
          (purpose !== "verify_email" ||
            (account.id === confirmedUserId &&
              account.email_verified_at === null)),
        );
  if (!eligible) return;

  const id = crypto.randomUUID(),
    code = verificationCode();
  const codeHash = await codeDigest(id, email, purpose, code);
  const subject = {
    register: "注册邮箱验证码",
    reset_password: "重置密码验证码",
    verify_email: "确认邮箱验证码",
  }[purpose];
  const text = `您的${subject}为：${code}\n\n验证码 ${EMAIL_CODE_TTL / 60} 分钟内有效，最多尝试 5 次。请勿向他人提供验证码。\n如果不是您本人操作，请忽略此邮件。`;
  // Freeze the provider payload now: retries must keep the same idempotency payload.
  const sender = validSender(env.MAIL_FROM)
    ? env.MAIL_FROM!
    : "Xboard Local <preview@localhost.test>";
  await d.batch([
    d.statement(
      `UPDATE mail_outbox SET status='failed',last_error='lease_exhausted',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
      WHERE id IN(SELECT id FROM mail_outbox WHERE status='sending' AND attempts>=5 AND lease_until<=? LIMIT 200)`,
      [time],
    ),
    d.statement(
      `UPDATE mail_outbox SET status='expired',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
      WHERE challenge_id IN (SELECT id FROM email_challenge WHERE email=? AND purpose=? AND consumed_at IS NULL)
      AND status IN ('pending','retry','sending')`,
      [email, purpose],
    ),
    d.statement(
      "UPDATE email_challenge SET consumed_at=?,consumed_by='superseded' WHERE email=? AND purpose=? AND consumed_at IS NULL",
      [time, email, purpose],
    ),
    d.statement(
      "INSERT INTO email_challenge(id,email,purpose,user_id,code_hash,created_at,expires_at) VALUES(?,?,?,?,?,?,?)",
      [
        id,
        email,
        purpose,
        account?.id ?? null,
        codeHash,
        time,
        time + EMAIL_CODE_TTL,
      ],
    ),
    d.statement(
      "INSERT INTO mail_outbox(id,challenge_id,from_email,to_email,subject,body,available_at,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      [id, id, sender, email, subject, text, time, time + EMAIL_CODE_TTL, time],
    ),
  ]);
}

export interface ValidatedChallenge {
  id: string;
  email: string;
  purpose: EmailPurpose;
  user_id: number | null;
}

/** Reserve a verification attempt atomically before expensive password work. */
export async function validateCode(
  env: Env,
  email: string,
  purpose: EmailPurpose,
  code: string,
): Promise<ValidatedChallenge> {
  const record = await db(env).first<
    ValidatedChallenge & { code_hash: string }
  >(
    `UPDATE email_challenge SET attempts=attempts+1
     WHERE email=? AND purpose=? AND consumed_at IS NULL AND expires_at>?
       AND attempts<? RETURNING id,email,purpose,user_id,code_hash`,
    [email, purpose, now(), CODE_ATTEMPTS],
  );
  if (
    !record ||
    !constantEqual(
      await codeDigest(record.id, email, purpose, code),
      record.code_hash,
    )
  )
    throw invalidCode();
  return {
    id: record.id,
    email: record.email,
    purpose: record.purpose,
    user_id: record.user_id,
  };
}

export function invalidCode(): ApiError {
  return new ApiError(422, "验证码无效、已使用或已过期", "invalid_email_code");
}

/** Put this statement and its guarded business mutation in the same D1 batch. */
export function claimCode(
  env: Env,
  challenge: ValidatedChallenge,
  owner: string,
): D1PreparedStatement {
  return db(env).statement(
    `UPDATE email_challenge SET consumed_at=unixepoch(),consumed_by=?
    WHERE id=? AND email=? AND purpose=? AND consumed_at IS NULL AND expires_at>unixepoch()
      AND attempts<=? AND (
        (purpose='register' AND NOT EXISTS(SELECT 1 FROM v2_user WHERE email=email_challenge.email)) OR
        (purpose<>'register' AND EXISTS(SELECT 1 FROM v2_user WHERE id=email_challenge.user_id AND email=email_challenge.email AND banned=0))
      )`,
    [owner, challenge.id, challenge.email, challenge.purpose, CODE_ATTEMPTS],
  );
}

export function clearClaimMail(
  env: Env,
  challenge: ValidatedChallenge,
  owner: string,
): D1PreparedStatement {
  return db(env).statement(
    `UPDATE mail_outbox SET status=CASE WHEN status='sent' THEN status ELSE 'expired' END,
      from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
    WHERE challenge_id=? AND EXISTS(SELECT 1 FROM email_challenge WHERE id=? AND consumed_by=?)`,
    [challenge.id, challenge.id, owner],
  );
}

interface OutboxRow {
  id: string;
  notification_id: string | null;
  from_email: string | null;
  to_email: string | null;
  subject: string | null;
  body: string | null;
  attempts: number;
  expires_at: number;
}

/** Lease + provider idempotency makes retry safe after a lost response or Worker termination. */
export async function flushOutbox(env: Env): Promise<void> {
  const d = db(env),
    time = now();
  await d.batch([
    d.statement(
      `UPDATE mail_outbox SET status='failed',last_error='lease_exhausted',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
      WHERE id IN(SELECT id FROM mail_outbox WHERE status='sending' AND attempts>=5 AND lease_until<=? LIMIT 200)`,
      [time],
    ),
    d.statement(
      `UPDATE mail_outbox SET status='expired',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL
      WHERE id IN (SELECT id FROM mail_outbox WHERE expires_at<=? AND status IN ('pending','retry','sending') ORDER BY expires_at,id LIMIT 200)`,
      [time],
    ),
    d.statement(
      "DELETE FROM email_challenge WHERE id IN (SELECT id FROM email_challenge WHERE expires_at<? ORDER BY expires_at,id LIMIT 200)",
      [time - 86400],
    ),
    d.statement(
      "DELETE FROM email_send_cooldown WHERE bucket IN (SELECT bucket FROM email_send_cooldown WHERE next_at<? ORDER BY next_at,bucket LIMIT 200)",
      [time - 3600],
    ),
    d.statement(
      "DELETE FROM mail_outbox WHERE id IN (SELECT id FROM mail_outbox WHERE created_at<? AND status IN ('sent','failed','expired') ORDER BY created_at,id LIMIT 200)",
      [time - 7 * 86400],
    ),
  ]);
  // Development has a CLI preview instead of a public mail endpoint or automatic delivery.
  if (
    env.ENVIRONMENT === "development" ||
    !env.RESEND_API_KEY ||
    !validSender(env.MAIL_FROM)
  )
    return;
  const owner = crypto.randomUUID();
  const rows = await d.all<OutboxRow>(
    `UPDATE mail_outbox SET status='sending',lease_owner=?,lease_until=?,attempts=attempts+1
    WHERE id IN (SELECT id FROM mail_outbox WHERE expires_at>? AND attempts<5 AND body IS NOT NULL
      AND ((status IN ('pending','retry') AND available_at<=?) OR (status='sending' AND lease_until<=?))
      ORDER BY available_at,created_at LIMIT 3)
    RETURNING id,notification_id,from_email,to_email,subject,body,attempts,expires_at`,
    [owner, time + 60, time, time, time],
  );
  for (const row of rows) {
    if (
      row.notification_id &&
      !(await notificationCanSend(env, row.notification_id))
    ) {
      await d.run(
        "UPDATE mail_outbox SET status='expired',from_email=NULL,to_email=NULL,subject=NULL,body=NULL,lease_owner=NULL,lease_until=NULL WHERE id=? AND lease_owner=?",
        [row.id, owner],
      );
      continue;
    }
    let error = "network_error",
      retryable = true;
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.RESEND_API_KEY,
          "Content-Type": "application/json",
          "Idempotency-Key": "xboard-email/" + row.id,
        },
        body: JSON.stringify({
          from: row.from_email,
          to: [row.to_email],
          subject: row.subject,
          text: row.body,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) {
        const parsed = z
          .object({ id: z.string().min(1).max(256) })
          .safeParse(await response.json());
        if (parsed.success) {
          await d.run(
            `UPDATE mail_outbox SET status='sent',provider_id=?,sent_at=?,from_email=NULL,to_email=NULL,subject=NULL,body=NULL,
            lease_owner=NULL,lease_until=NULL,last_error=NULL WHERE id=? AND status='sending' AND lease_owner=?`,
            [parsed.data.id, now(), row.id, owner],
          );
          continue;
        }
        error = "invalid_provider_response";
      } else {
        error = "provider_http_" + response.status;
        retryable =
          response.status >= 500 || [408, 409, 429].includes(response.status);
        await response.body?.cancel();
      }
    } catch {
      /* Persist only a category; provider bodies may contain credentials. */
    }
    const dead = !retryable || row.attempts >= 5 || row.expires_at <= now();
    const retryAt = now() + Math.min(120, 15 * 2 ** (row.attempts - 1));
    await d.run(
      `UPDATE mail_outbox SET status=?,available_at=?,last_error=?,lease_owner=NULL,lease_until=NULL,
      from_email=CASE WHEN ? THEN NULL ELSE from_email END,to_email=CASE WHEN ? THEN NULL ELSE to_email END,
      subject=CASE WHEN ? THEN NULL ELSE subject END,body=CASE WHEN ? THEN NULL ELSE body END
      WHERE id=? AND status='sending' AND lease_owner=?`,
      [
        dead ? "failed" : "retry",
        retryAt,
        error,
        Number(dead),
        Number(dead),
        Number(dead),
        Number(dead),
        row.id,
        owner,
      ],
    );
  }
}
