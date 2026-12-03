import assert from "node:assert/strict";
import { harness, U } from "./harness.ts";

const email = "bootstrap@example.test";
const password = "one-time-bootstrap-passphrase-2026";
const bindings = {
  ADMIN_EMAIL: " Bootstrap@Example.Test ",
  ADMIN_PASSWORD: password,
};
const loginPath = "/api/v1/passport/auth/login";
const registerPath = "/api/v1/passport/auth/register";
type Harness = Awaited<ReturnType<typeof harness>>;
type Login = { is_admin: boolean; auth_data: string };
const login = (h: Harness, value = password, expected = 200) =>
  h.api<Login>(loginPath, 0, { email, password: value }, expected);
const users = (h: Harness) =>
  h.one<{ n: number }>("SELECT COUNT(*) AS n FROM v2_user");
const audit = (h: Harness) =>
  h.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action='system.bootstrap_admin'",
  );

{
  const h = await harness(0, bindings);
  try {
    await h.api(registerPath, 0, { email, password }, 409);
    await login(h, "incorrect-password", 401);
    assert.equal((await users(h))!.n, 0);
    const results = await Promise.all([login(h), login(h)]);
    assert.ok(results.every((r) => r.is_admin && r.auth_data));
    assert.equal((await users(h))!.n, 1);
    assert.equal((await audit(h))!.n, 1);
    const row = await h.one<{
      is_admin: number;
      plan_id: number | null;
      password: string;
    }>("SELECT * FROM v2_user WHERE email=?", email);
    assert.ok(row);
    assert.equal(row.is_admin, 1);
    assert.equal(row.plan_id, null);
    assert.match(row.password, /^\$argon2id\$/);
    assert.notEqual(row.password, password);
    assert.ok(!JSON.stringify(results).includes(password));
    assert.ok(
      !JSON.stringify(
        await h.one<{
          id: number;
          actor_id: number | null;
          action: string;
          target: string;
          detail: string;
          created_at: number;
        }>("SELECT * FROM audit_log WHERE action='system.bootstrap_admin'"),
      ).includes(password),
    );
    const newPassword = "changed-database-passphrase-2026";
    const changed = await h.request(
      U + "/changePassword",
      0,
      { old_password: password, new_password: newPassword },
      { authorization: "Bearer " + results[0]!.auth_data },
    );
    assert.equal(changed.status, 200);
    await login(h, password, 401);
    assert.equal((await login(h, newPassword)).is_admin, true);
    // Removing the role cannot reactivate a lingering runtime bootstrap credential.
    await h.run("UPDATE v2_user SET is_admin=0 WHERE email=?", email);
    await login(h, password, 401);
    assert.equal((await login(h, newPassword)).is_admin, false);
    assert.equal((await audit(h))!.n, 1);
    await h.run("UPDATE v2_user SET banned=1 WHERE email=?", email);
    await login(h, newPassword, 401);
    assert.equal((await users(h))!.n, 1);
    console.log(
      "✓ concurrent first login creates one administrator; password changes, demotion and bans remain authoritative",
    );
  } finally {
    await h.dispose();
  }
}
{
  const h = await harness(1, bindings);
  try {
    const original = await h.one<{ password: string }>(
      "SELECT password FROM v2_user WHERE id=1",
    );
    await login(h, password, 401);
    assert.equal((await users(h))!.n, 1);
    assert.deepEqual(
      await h.one<{ password: string }>(
        "SELECT password FROM v2_user WHERE id=1",
      ),
      original,
    );
    assert.equal((await audit(h))!.n, 0);
    console.log("✓ an existing administrator prevents all bootstrap mutations");
  } finally {
    await h.dispose();
  }
}
{
  const h = await harness(0, bindings);
  try {
    await h.run(
      "INSERT INTO v2_user(email,password,uuid,token) VALUES(?,?,'regular-user-uuid','regular-user-token')",
      email,
      "existing-password-hash",
    );
    await login(h, password, 409);
    assert.deepEqual(
      await h.one<{ is_admin: number; password: string }>(
        "SELECT is_admin,password FROM v2_user WHERE email=?",
        email,
      ),
      { is_admin: 0, password: "existing-password-hash" },
    );
    assert.equal((await audit(h))!.n, 0);
    console.log(
      "✓ an existing ordinary account is never promoted or overwritten",
    );
  } finally {
    await h.dispose();
  }
}
{
  const h = await harness(0, { ...bindings, ADMIN_PASSWORD: "weak" });
  try {
    await login(h, "weak", 503);
    assert.equal((await users(h))!.n, 0);
    console.log(
      "✓ an invalid bootstrap password cannot create a weak administrator account",
    );
  } finally {
    await h.dispose();
  }
}
{
  const h = await harness(0);
  try {
    await login(h, password, 401);
    await h.api(registerPath, 0, { email, password }, 201);
    assert.equal((await login(h)).is_admin, false);
    assert.equal((await audit(h))!.n, 0);
    console.log(
      "✓ without both secrets ordinary registration and login are unchanged",
    );
  } finally {
    await h.dispose();
  }
}
{
  const h = await harness(0, bindings);
  try {
    await h.run(
      "CREATE TRIGGER bootstrap_test_failure BEFORE INSERT ON audit_log WHEN NEW.action='system.bootstrap_admin' BEGIN SELECT RAISE(ABORT,'injected bootstrap failure'); END",
    );
    await login(h, password, 422);
    assert.equal((await users(h))!.n, 0);
    assert.equal((await audit(h))!.n, 0);
    await h.run("DROP TRIGGER bootstrap_test_failure");
    assert.equal((await login(h)).is_admin, true);
    console.log(
      "✓ administrator creation and audit roll back together and can be retried",
    );
  } finally {
    await h.dispose();
  }
}
console.log("Runtime administrator bootstrap regression passed.");
