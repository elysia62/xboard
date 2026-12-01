import assert from "node:assert/strict";
import { harness, U, A } from "./harness.mjs";

const h = await harness(2, {
  ENVIRONMENT: "production",
  APP_URL: "",
  API_URL: "",
  ALLOWED_ORIGINS: "",
});
try {
  const read = (origin, path, headers = {}) =>
    h.mf.dispatchFetch(origin + path, {
      headers: { authorization: "Bearer " + h.tokens[0], ...headers },
    });
  const first = "https://xboard.team.workers.dev";
  const second = "https://panel.custom-domain.dev";
  const results = await Promise.all(
    [first, second, first].map(async (origin) => {
      const response = await read(origin, U + "/getSubscribe", {
        origin,
        "x-forwarded-host": "untrusted.test",
        "x-forwarded-proto": "http",
        forwarded: "host=untrusted.test;proto=http",
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      const { data } = await response.json();
      assert.equal(new URL(data.subscribe_url).origin, origin);
      return data.subscribe_url;
    }),
  );
  assert.equal(results[0], results[2]);
  assert.notEqual(results[0], results[1]);
  const untrusted = await read(first, U + "/getSubscribe", {
    origin: "https://untrusted.test",
  });
  assert.equal(untrusted.headers.get("access-control-allow-origin"), null);
  assert.equal(
    new URL((await untrusted.json()).data.subscribe_url).origin,
    first,
  );
  const appConfig = await read(first, A + "/app/fetch");
  assert.equal((await appConfig.json()).data.app_url, first);

  for (const origin of ["https://untrusted.test", "null", second]) {
    const preflight = await h.mf.dispatchFetch(first + U + "/logout", {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST" },
    });
    assert.equal(preflight.headers.get("access-control-allow-origin"), null);
    const denied = await h.mf.dispatchFetch(first + U + "/logout", {
      method: "POST",
      headers: { origin, cookie: "xboard_session=" + h.tokens[1] },
    });
    assert.equal(denied.status, 403);
  }
  const allowed = await h.mf.dispatchFetch(first + U + "/logout", {
    method: "POST",
    headers: { origin: first, cookie: "xboard_session=" + h.tokens[1] },
  });
  assert.equal(allowed.status, 200);
  console.log(
    "✓ request hostname supplies site/subscription URLs; concurrent domains, forwarded headers and cross-origin cookies stay isolated",
  );
} finally {
  await h.dispose();
}

const configured = "https://canonical.valid-domain.dev";
const custom = await harness(2, {
  ENVIRONMENT: "production",
  APP_URL: configured,
  API_URL: configured,
  ALLOWED_ORIGINS: configured,
});
try {
  const response = await custom.request(U + "/getSubscribe", 2, undefined, {
    origin: configured,
  });
  assert.equal(response.headers.get("access-control-allow-origin"), configured);
  assert.equal(
    new URL((await response.json()).data.subscribe_url).origin,
    configured,
  );
  const denied = await custom.request(
    U + "/logout",
    2,
    {},
    {
      origin: "https://api.test",
    },
  );
  assert.equal(denied.status, 403);
  console.log("✓ explicitly configured origin remains authoritative");
} finally {
  await custom.dispose();
}
