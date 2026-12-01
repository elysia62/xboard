import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Miniflare } from "miniflare";
import { statements } from "./sql.mjs";
import { seedSite } from "./site-fixture.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = await mkdtemp(join(tmpdir(), "xboard-identity-"));
let mf;
const sent = [];
const delivered = new Map();
let failNext = false,
  loseReply = false;
try {
  const config = join(temporary, "wrangler.json");
  const build = join(temporary, "worker");
  await writeFile(
    config,
    JSON.stringify({
      name: "xboard-identity-test",
      main: resolve(root, "tests/identity-worker.ts"),
      compatibility_date: "2026-11-17",
    }),
  );
  const result = spawnSync(
    "bun",
    [
      "x",
      "wrangler",
      "deploy",
      "--dry-run",
      "--config",
      config,
      "--outdir",
      build,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stdout + "\n" + result.stderr);
  const files = (await readdir(build)).filter((v) =>
    /\.(?:js|mjs|wasm)$/.test(v),
  );
  const entry = files.find(
    (v) => v === "identity-worker.js" || v === "identity-worker.mjs",
  );
  assert.ok(entry, JSON.stringify(files));
  const modules = [
    { type: "ESModule", path: join(build, entry) },
    ...files
      .filter((v) => v !== entry)
      .map((v) => ({
        type: v.endsWith(".wasm") ? "CompiledWasm" : "ESModule",
        path: join(build, v),
      })),
  ];
  const shared = {
    modulesRoot: build,
    modules,
    compatibilityDate: "2026-11-17",
    d1Databases: { DB: "identity-test-db" },
    kvNamespaces: { CACHE: "identity-test-cache" },
  };
  const bindings = {
    ENVIRONMENT: "production",
    EMAIL_VERIFY_REQUIRED: "true",
    MAIL_FROM: "Xboard <identity@example.test>",
    RESEND_API_KEY: "re_fixture_never_real",
  };
  mf = new Miniflare({
    d1Persist: join(temporary, "d1"),
    workers: [
      {
        name: "identity",
        ...shared,
        bindings,
        outboundService: async (request) => {
          assert.equal(request.url, "https://api.resend.com/emails");
          assert.equal(
            request.headers.get("authorization"),
            "Bearer re_fixture_never_real",
          );
          const key = request.headers.get("idempotency-key");
          assert.match(key ?? "", /^xboard-email\//);
          const payload = await request.json();
          assert.equal(payload.from, bindings.MAIL_FROM);
          sent.push({ key, payload });
          if (failNext) {
            failNext = false;
            return Response.json({ message: "temporary" }, { status: 503 });
          }
          if (delivered.has(key)) {
            assert.deepEqual(payload, delivered.get(key).payload);
            return Response.json({ id: delivered.get(key).id });
          }
          const id = "email_" + delivered.size;
          delivered.set(key, { id, payload });
          if (loseReply) {
            loseReply = false;
            return Response.json(
              { message: "response lost after delivery" },
              { status: 503 },
            );
          }
          return Response.json({ id });
        },
      },
      {
        name: "preview",
        ...shared,
        bindings: {
          ...bindings,
          ENVIRONMENT: "development",
          RESEND_API_KEY: "",
          MAIL_FROM: "",
        },
        outboundService: () => {
          throw new Error("Local preview must not send external email");
        },
      },
    ],
  });
  const db = await mf.getD1Database("DB", "identity");
  const worker = await mf.getWorker("identity");
  const preview = await mf.getWorker("preview");
  for (const name of (
    await readdir(resolve(root, "packages/database/migrations"))
  )
    .filter((v) => v.endsWith(".sql"))
    .sort()) {
    const sql = statements(
      await readFile(
        resolve(root, "packages/database/migrations", name),
        "utf8",
      ),
    );
    for (let i = 0; i < sql.length; i += 40)
      await db.batch(sql.slice(i, i + 40).map((value) => db.prepare(value)));
  }
  await seedSite(db, { allowed_origins: ["https://panel.test"] });
  const query = (sql, ...values) =>
    db
      .prepare(sql)
      .bind(...values)
      .first();
  const run = (sql, ...values) =>
    db
      .prepare(sql)
      .bind(...values)
      .run();
  let sequence = 1;
  async function request(path, body, options = {}) {
    const headers = {
      "content-type": "application/json",
      "cf-connecting-ip": options.ip ?? `192.0.2.${sequence++}`,
    };
    if (options.token) headers.authorization = "Bearer " + options.token;
    return (options.preview ? preview : worker).fetch(
      "https://api.test" + path,
      {
        method: body === undefined ? "GET" : "POST",
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
  }
  async function api(path, body, options = {}) {
    const r = await request(path, body, options);
    const v = await r.json();
    assert.ok(r.ok, `${path} ${r.status}: ${JSON.stringify(v)}`);
    return v.data;
  }
  async function status(path, expected, body, options = {}) {
    const r = await request(path, body, options);
    const v = await r.json();
    assert.equal(r.status, expected, JSON.stringify(v));
    return v;
  }
  async function eventually(predicate, label) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("Timeout: " + label);
  }
  const passport = "/api/v1/passport",
    sendPath = passport + "/comm/sendEmailVerify",
    register = passport + "/auth/register",
    forget = passport + "/auth/forget",
    loginPath = passport + "/auth/login";
  const password = "identity initial fixture password",
    newPassword = "identity updated fixture password";
  async function send(email, purpose, options = {}) {
    return api(sendPath, { email, purpose }, options);
  }
  const codeFrom = (text) => text.match(/\b(\d{12})\b/)?.[1];
  async function codeFor(email, purpose) {
    const row = await query(
      "SELECT id FROM email_challenge WHERE email=? AND purpose=? AND consumed_at IS NULL",
      email,
      purpose,
    );
    assert.ok(row);
    await eventually(
      () => delivered.has("xboard-email/" + row.id),
      "mocked email delivery",
    );
    const code = codeFrom(delivered.get("xboard-email/" + row.id).payload.text);
    assert.match(code ?? "", /^\d{12}$/);
    return { id: row.id, code };
  }
  // Binding is disabled by default in the original suite; this environment requires verification.
  await status(register, 422, { email: "verified@example.test", password });
  await Promise.all([
    send("verified@example.test", "register"),
    send("verified@example.test", "register"),
  ]);
  const challengeRow = await query(
    "SELECT * FROM email_challenge WHERE email=? AND purpose='register'",
    "verified@example.test",
  );
  const { id: challengeId, code } = await codeFor(
    "verified@example.test",
    "register",
  );
  assert.notEqual(challengeRow.code_hash, code);
  assert.equal(
    challengeRow.code_hash,
    createHash("sha256")
      .update(
        JSON.stringify([
          "email-code-v1",
          challengeId,
          "verified@example.test",
          "register",
          code,
        ]),
      )
      .digest("hex"),
  );
  await eventually(
    async () =>
      (await query("SELECT body FROM mail_outbox WHERE id=?", challengeId))
        .body === null,
    "outbox PII cleanup",
  );
  assert.equal(
    (
      await query(
        "SELECT COUNT(*) AS n FROM mail_outbox WHERE challenge_id=?",
        challengeId,
      )
    ).n,
    1,
  );
  const concurrent = await Promise.all([
    request(register, {
      email: "verified@example.test",
      password,
      email_code: code,
    }),
    request(register, {
      email: "verified@example.test",
      password,
      email_code: code,
    }),
  ]);
  assert.equal(concurrent.filter((r) => r.status === 201).length, 1);
  assert.ok(concurrent.every((r) => [201, 409, 422].includes(r.status)));
  const user = await query(
    "SELECT * FROM v2_user WHERE email=?",
    "verified@example.test",
  );
  assert.ok(user.email_verified_at);
  await status(register, 409, {
    email: "verified@example.test",
    password,
    email_code: code,
  });
  console.log(
    "✓ Required email verification, hashed codes, concurrent one-time consumption, send deduplication",
  );

  const login = await api(loginPath, {
    email: "verified@example.test",
    password,
  });
  const before = await query(
    "SELECT token,uuid FROM v2_user WHERE id=?",
    user.id,
  );
  const unknown = await request(sendPath, {
    email: "unknown@example.test",
    purpose: "reset_password",
  });
  const known = await request(sendPath, {
    email: "verified@example.test",
    purpose: "reset_password",
  });
  assert.equal(unknown.status, known.status);
  assert.deepEqual(await unknown.json(), await known.json());
  assert.equal(
    await query(
      "SELECT id FROM email_challenge WHERE email=? AND purpose='reset_password'",
      "unknown@example.test",
    ),
    null,
  );
  const recovery = await codeFor("verified@example.test", "reset_password");
  await status(forget, 422, {
    email: "unknown@example.test",
    password: newPassword,
    email_code: recovery.code,
  });
  await status(forget, 422, {
    email: "verified@example.test",
    password: newPassword,
    email_code: "000000000000",
  });
  const resets = await Promise.all([
    request(forget, {
      email: "verified@example.test",
      password: newPassword,
      email_code: recovery.code,
    }),
    request(forget, {
      email: "verified@example.test",
      password: newPassword,
      email_code: recovery.code,
    }),
  ]);
  assert.equal(resets.filter((r) => r.status === 200).length, 1);
  assert.ok(resets.every((r) => [200, 422].includes(r.status)));
  await status("/api/v1/user/info", 401, undefined, { token: login.auth_data });
  await status(loginPath, 401, { email: "verified@example.test", password });
  await api(loginPath, {
    email: "verified@example.test",
    password: newPassword,
  });
  const after = await query(
    "SELECT token,uuid FROM v2_user WHERE id=?",
    user.id,
  );
  assert.notEqual(before.token, after.token);
  assert.notEqual(before.uuid, after.uuid);
  console.log(
    "✓ Recovery does not enumerate users; reset revokes sessions and subscription credentials atomically",
  );

  // Optional verification supports existing accounts and an authenticated confirmation flow.
  await run(
    "INSERT INTO v2_settings(key,value) VALUES('email_verify_required','false') ON CONFLICT(key) DO UPDATE SET value='false'",
  );
  await api(register, { email: "optional@example.test", password });
  const optional = await api(loginPath, {
    email: "optional@example.test",
    password,
  });
  assert.equal(
    (
      await api("/api/v1/user/emailStatus", undefined, {
        token: optional.auth_data,
      })
    ).verified,
    false,
  );
  await status(sendPath, 401, {
    email: "optional@example.test",
    purpose: "verify_email",
  });
  await status(
    sendPath,
    403,
    { email: "verified@example.test", purpose: "verify_email" },
    { token: optional.auth_data },
  );
  await send("optional@example.test", "verify_email", {
    token: optional.auth_data,
  });
  const verify = await codeFor("optional@example.test", "verify_email");
  await api(
    "/api/v1/user/verifyEmail",
    { email_code: verify.code },
    { token: optional.auth_data },
  );
  await status("/api/v1/user/info", 401, undefined, {
    token: optional.auth_data,
  });
  const verifiedLogin = await api(loginPath, {
    email: "optional@example.test",
    password,
  });
  assert.equal(
    (
      await api("/api/v1/user/emailStatus", undefined, {
        token: verifiedLogin.auth_data,
      })
    ).verified,
    true,
  );
  console.log(
    "✓ Optional registration and authenticated email confirmation with session revocation",
  );

  await send("attempt-limit@example.test", "register");
  const limited = await codeFor("attempt-limit@example.test", "register");
  for (let i = 0; i < 5; i++)
    await status(register, 422, {
      email: "attempt-limit@example.test",
      password,
      email_code: "000000000000",
    });
  await status(register, 422, {
    email: "attempt-limit@example.test",
    password,
    email_code: limited.code,
  });
  assert.equal(
    (await query("SELECT attempts FROM email_challenge WHERE id=?", limited.id))
      .attempts,
    5,
  );
  await send("expired@example.test", "register");
  const expired = await codeFor("expired@example.test", "register");
  await run(
    "UPDATE email_challenge SET created_at=unixepoch()-1000,expires_at=unixepoch()-1 WHERE id=?",
    expired.id,
  );
  await status(register, 422, {
    email: "expired@example.test",
    password,
    email_code: expired.code,
  });
  const ip = "198.51.100.25";
  for (let i = 0; i < 10; i++)
    await send(`no-account-${i}@example.test`, "reset_password", { ip });
  await status(
    sendPath,
    429,
    { email: "no-account-11@example.test", purpose: "reset_password" },
    { ip },
  );
  console.log(
    "✓ Code expiry, five-attempt lockout, and independent mail IP throttling",
  );

  failNext = true;
  await send("retry@example.test", "register");
  const retry = await query(
    "SELECT id FROM email_challenge WHERE email=?",
    "retry@example.test",
  );
  await eventually(
    async () =>
      (await query("SELECT status FROM mail_outbox WHERE id=?", retry.id))
        .status === "retry",
    "provider failure recorded",
  );
  assert.ok(
    (await query("SELECT body FROM mail_outbox WHERE id=?", retry.id)).body,
  );
  await run("UPDATE mail_outbox SET available_at=0 WHERE id=?", retry.id);
  await Promise.all([
    worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }),
    worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }),
  ]);
  await eventually(
    async () =>
      (await query("SELECT status FROM mail_outbox WHERE id=?", retry.id))
        .status === "sent",
    "provider retry",
  );
  assert.equal(
    sent.filter((v) => v.key === "xboard-email/" + retry.id).length,
    2,
  );

  loseReply = true;
  await send("response-lost@example.test", "register");
  const lost = await query(
    "SELECT id FROM email_challenge WHERE email=?",
    "response-lost@example.test",
  );
  await eventually(
    async () =>
      (await query("SELECT status FROM mail_outbox WHERE id=?", lost.id))
        .status === "retry",
    "lost response retry",
  );
  assert.ok(delivered.has("xboard-email/" + lost.id));
  await run("UPDATE mail_outbox SET available_at=0 WHERE id=?", lost.id);
  await worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() });
  await eventually(
    async () =>
      (await query("SELECT status FROM mail_outbox WHERE id=?", lost.id))
        .status === "sent",
    "idempotent retry completed",
  );
  assert.equal(
    sent.filter((v) => v.key === "xboard-email/" + lost.id).length,
    2,
  );
  assert.equal(
    (await query("SELECT body FROM mail_outbox WHERE id=?", lost.id)).body,
    null,
  );
  console.log(
    "✓ Persistent retry, concurrent leases, stable provider idempotency after a lost delivery response",
  );

  const sentBefore = sent.length;
  await send("preview@example.test", "register", { preview: true });
  const previewRow = await query(
    "SELECT * FROM mail_outbox WHERE to_email=?",
    "preview@example.test",
  );
  assert.equal(previewRow.status, "pending");
  assert.match(codeFrom(previewRow.body), /^\d{12}$/);
  assert.equal(sent.length, sentBefore);
  await run(
    "UPDATE mail_outbox SET expires_at=unixepoch()-1 WHERE id=?",
    previewRow.id,
  );
  await preview.scheduled({ cron: "* * * * *", scheduledTime: Date.now() });
  assert.equal(
    (await query("SELECT body FROM mail_outbox WHERE id=?", previewRow.id))
      .body,
    null,
  );
  console.log(
    "✓ Development preview stays local and expires without external delivery",
  );
  console.log(
    "Identity integration checks passed. Every provider request was mocked; no real email was sent.",
  );
} finally {
  if (mf) await mf.dispose();
  await rm(temporary, { recursive: true, force: true });
}
