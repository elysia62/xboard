import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { harness, A } from "./harness.mjs";
const h = await harness(),
  { run, one } = h;
const P = "/api/v1/passport",
  password = randomBytes(24).toString("hex");
let sequence = 0;
async function request(path, data, uid = 0) {
  const response = await h.request(path, uid, data, {
    "cf-connecting-ip": "192.0.2." + ((++sequence % 250) + 1),
  });
  return { response, body: await response.json() };
}
async function api(path, data, expected = 200, uid = 0) {
  const { response, body } = await request(path, data, uid);
  assert.equal(response.status, expected, path + ": " + JSON.stringify(body));
  return response.ok ? body.data : body.error;
}
try {
  let config = {
    site_name: "Registration",
    registration_open: true,
    email_verify_required: false,
    reset_traffic_method: "monthly",
    email_whitelist_enable: false,
    email_whitelist_suffix: [],
  };
  const save = async (patch, expected = 200) => {
    const next = { ...config, ...patch };
    const result = await api(A + "/config/save", next, expected, 1);
    if (expected === 200) config = next;
    return result;
  };
  const register = (email, extra = {}, expected = 201) =>
    api(P + "/auth/register", { email, password, ...extra }, expected);
  const send = (email, extra = {}, expected = 200) =>
    api(
      P + "/comm/sendEmailVerify",
      { email, purpose: "register", ...extra },
      expected,
    );
  const codeFor = async (email) => {
    const row = await one(
      "SELECT body FROM mail_outbox WHERE to_email=? ORDER BY created_at DESC LIMIT 1",
      email,
    );
    const code = row?.body?.match(/\b(\d{12})\b/)?.[1];
    assert.ok(code, "Expected local-only mail preview");
    return code;
  };
  const count = async (table) =>
    (await one(`SELECT COUNT(*) AS n FROM ${table}`)).n;
  const publicConfig = () => api("/api/v1/guest/comm/config");
  await register("Baseline@Example.test");
  const baseline = await one(
    "SELECT * FROM v2_user WHERE email='baseline@example.test'",
  );
  assert.equal(baseline.plan_id, null);
  assert.equal(baseline.group_id, null);
  assert.equal(baseline.transfer_enable, 0);
  assert.equal(await count("account_registration"), 1);
  await register("BASELINE@example.test", {}, 409);
  await save({
    email_whitelist_enable: true,
    email_whitelist_suffix: [" EXAMPLE.TEST ", "example.test"],
    email_verify_required: true,
  });
  const published = await publicConfig();
  assert.equal(published.email_verify_required, true);
  assert.deepEqual(published.email_whitelist_suffix, ["example.test"]);
  assert.deepEqual(
    (await api(A + "/config/fetch", undefined, 200, 1)).email_whitelist_suffix,
    ["example.test"],
  );
  for (const list of [
    [],
    ["*.example.test"],
    ["@example.test"],
    ["https://example.test"],
    ["example.test."],
    ["localhost"],
  ])
    await save({ email_whitelist_suffix: list }, 422);
  for (const email of [
    "deny@evilexample.test",
    "deny@sub.example.test",
    "deny@example.net",
  ]) {
    assert.equal(
      (await send(email, {}, 422)).code,
      "registration_email_domain",
    );
    assert.equal(
      (await register(email, {}, 422)).code,
      "registration_email_domain",
    );
  }
  await save({ registration_open: false });
  assert.equal(
    (await send("closed@example.test", {}, 403)).code,
    "registration_closed",
  );
  assert.equal(
    (await register("closed@example.test", {}, 403)).code,
    "registration_closed",
  );
  await save({ registration_open: true });
  console.log(
    "✓ Registration normalizes email/domain policy, rejects malformed or unlisted domains, and enforces live registration closure before mail or account writes",
  );

  const email = "verified@example.test";
  await send(email.toUpperCase());
  const code = await codeFor(email),
    bad = code === "000000000000" ? "111111111111" : "000000000000";
  await register(email, {}, 422);
  await register(email, { email_code: bad }, 422);
  const attempts = (
    await one("SELECT attempts FROM email_challenge WHERE email=?", email)
  ).attempts;
  assert.ok(attempts >= 1);
  const parallel = await Promise.all(
    Array.from({ length: 6 }, () =>
      request(P + "/auth/register", { email, password, email_code: code }),
    ),
  );
  assert.equal(parallel.filter((r) => r.response.status === 201).length, 1);
  assert.ok(parallel.every((r) => [201, 409, 422].includes(r.response.status)));
  const user = await one("SELECT * FROM v2_user WHERE email=?", email);
  assert.ok(user.email_verified_at);
  assert.equal(user.plan_id, null);
  assert.equal(user.service_generation, 0);
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM account_registration WHERE user_id=?",
        user.id,
      )
    ).n,
    1,
  );
  const challenge = await one(
    "SELECT * FROM email_challenge WHERE email=?",
    email,
  );
  assert.ok(challenge.consumed_at);
  assert.ok(challenge.consumed_by);
  assert.equal(
    (
      await one(
        "SELECT body FROM mail_outbox WHERE challenge_id=?",
        challenge.id,
      )
    ).body,
    null,
  );
  await assert.rejects(
    run(
      "UPDATE account_registration SET verification_required=0 WHERE user_id=?",
      user.id,
    ),
    /immutable_registration/,
  );
  await assert.rejects(
    run("DELETE FROM account_registration WHERE user_id=?", user.id),
    /immutable_registration/,
  );
  console.log(
    "✓ Concurrent verified registrations consume one code once, produce one account/event, clear private mail and preserve immutable registration evidence",
  );

  // Inject a policy change after user insertion but before the guarded registration
  // event to exercise the exact transaction boundary, not a sequential HTTP race.
  const raceEmail = "policy-race@example.test";
  await send(raceEmail);
  const raceCode = await codeFor(raceEmail);
  const beforeChallenge = await one(
    "SELECT * FROM email_challenge WHERE email=?",
    raceEmail,
  );
  await run(
    `CREATE TRIGGER test_registration_policy_race AFTER INSERT ON v2_user WHEN NEW.email='${raceEmail}' BEGIN UPDATE v2_settings SET value='false' WHERE key='registration_open'; END`,
  );
  try {
    const error = await register(raceEmail, { email_code: raceCode }, 409);
    assert.equal(error.code, "registration_policy_changed");
    assert.equal(
      await one("SELECT id FROM v2_user WHERE email=?", raceEmail),
      null,
    );
    const after = await one(
      "SELECT * FROM email_challenge WHERE email=?",
      raceEmail,
    );
    assert.equal(after.consumed_at, null);
    assert.equal(after.consumed_by, null);
    assert.equal(after.code_hash, beforeChallenge.code_hash);
    assert.equal(
      (await publicConfig()).registration_open,
      true,
      "Injected policy mutation must roll back too",
    );
  } finally {
    await run("DROP TRIGGER test_registration_policy_race");
  }
  await register(raceEmail, { email_code: raceCode });
  await assert.rejects(
    run(
      "INSERT INTO email_challenge(id,email,purpose,code_hash,created_at,expires_at) VALUES(?,'race@evilexample.test','register',?,unixepoch(),unixepoch()+600)",
      randomUUID(),
      "0".repeat(64),
    ),
    /registration_email_domain/,
  );
  await save({ registration_open: false });
  await assert.rejects(
    run(
      "INSERT INTO email_challenge(id,email,purpose,code_hash,created_at,expires_at) VALUES(?,'direct@example.test','register',?,unixepoch(),unixepoch()+600)",
      randomUUID(),
      "0".repeat(64),
    ),
    /registration_closed/,
  );
  await save({
    registration_open: true,
    email_verify_required: false,
    email_whitelist_enable: false,
  });
  assert.deepEqual((await publicConfig()).email_whitelist_suffix, []);
  await register("open@example.net");
  assert.equal(
    (
      await one(
        "SELECT COUNT(*) AS n FROM account_registration WHERE user_id<=6",
      )
    ).n,
    0,
    "Direct import/admin users must not fabricate public registration events",
  );
  assert.deepEqual(
    (await h.db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
  console.log(
    "✓ Mid-transaction policy changes roll back user, code claim and event; D1 independently rejects mail after closure or whitelist changes; direct account creation stays separate",
  );
} finally {
  await h.dispose();
}
