import type { ApiEnvelope } from "./test-types.ts";
import type {
  AdminConfig,
  SubscribeInfo,
  SiteConfig,
} from "@xboard/api-client";
import { required } from "./test-types.ts";
import assert from "node:assert/strict";
import { harness, U, A } from "./harness.ts";

const h = await harness(
  2,
  {
    ENVIRONMENT: "production",
  },
  { site: null },
);
try {
  const read = (
    origin: string,
    path: string,
    headers: Record<string, string> = {},
  ) =>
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
      const { data } = (await response.json()) as ApiEnvelope<SubscribeInfo>;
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
    new URL(
      ((await untrusted.json()) as ApiEnvelope<SubscribeInfo>).data
        .subscribe_url,
    ).origin,
    first,
  );
  const appConfig = await read(first, A + "/app/fetch");
  assert.equal(
    ((await appConfig.json()) as ApiEnvelope<{ app_url: string }>).data.app_url,
    first,
  );

  for (const origin of ["https://untrusted.test", "null", second] as const) {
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

const editable = await harness(3, {}, { assets: true, site: null });
try {
  const defaults = {
    subscribe_path: "s",
  };
  assert.deepEqual(
    (await editable.api<AdminConfig>(A + "/config/fetch", 1)).site,
    defaults,
  );
  const setting = (site: unknown) => ({
    site_name: "D1 panel",
    registration_open: true,
    site,
  });
  await editable.api(A + "/config/save", 2, setting(defaults), 403);
  const chosen = {
    subscribe_path: "feed",
  };
  for (const invalid of [
    { ...chosen, app_url: "http://panel.example.test" },
    { ...chosen, api_url: "https://subscribe.example.test/path" },
    { ...chosen, allowed_origins: ["*"] },
    {
      ...chosen,
      allowed_origins: [
        "https://client.example.test",
        "https://client.example.test",
      ],
    },
    ...[
      "api",
      "admin",
      "assets",
      "dashboard",
      "node",
      "feed/child",
      "Feed",
      "",
    ].map((subscribe_path) => ({ ...chosen, subscribe_path })),
  ] as const)
    await editable.api(A + "/config/save", 1, setting(invalid), 422);
  assert.deepEqual(
    (await editable.api<AdminConfig>(A + "/config/fetch", 1)).site,
    defaults,
  );
  await editable.api(A + "/config/save", 1, setting(chosen));
  const branding = {
    logo: "https://static.example.test/logo.png",
  };
  await editable.api(A + "/config/save", 1, {
    ...setting(chosen),
    ...branding,
  });
  const guest = await editable.api<SiteConfig>("/api/v1/guest/comm/config", 0);
  assert.equal(guest.logo, branding.logo);
  const telegram = {
    telegram_discuss_link: "https://t.me/xboard_test",
    telegram_bot_enable: false,
    telegram_webhook_url: "",
    revision: 0,
  };
  await editable.api(A + "/config/telegram", 1, telegram);
  assert.equal(
    (
      await editable.api<import("@xboard/contracts").TelegramUserConfig>(
        "/api/v1/user/comm/config",
        2,
      )
    ).telegram_discuss_link,
    telegram.telegram_discuss_link,
  );
  await editable.api(
    A + "/config/telegram",
    1,
    {
      ...telegram,
      revision: 1,
      telegram_discuss_link: "https://untrusted.test/room",
    },
    422,
  );
  assert.equal(
    JSON.parse(
      required(
        await editable.one<{ value: string }>(
          "SELECT value FROM v2_settings WHERE key='logo'",
        ),
      ).value,
    ),
    branding.logo,
  );
  for (const invalid of [{ logo: "javascript:alert(1)" }] as const)
    await editable.api(
      A + "/config/save",
      1,
      { ...setting(chosen), ...invalid },
      422,
    );
  const app = await editable.api<
    import("@xboard/contracts").AppConfig & { app_url: string }
  >(A + "/app/fetch", 1);
  await editable.api<
    import("@xboard/contracts").AppConfig & { app_url: string }
  >(A + "/app/save", 1, { ...app, app_url: "https://untrusted.test" }, 422);

  assert.deepEqual(
    JSON.parse(
      required(
        await editable.one<{ value: string }>(
          "SELECT value FROM v2_settings WHERE key='site'",
        ),
      ).value,
    ),
    chosen,
  );
  assert.deepEqual(
    (await editable.api<AdminConfig>(A + "/config/fetch", 1)).site,
    chosen,
  );
  assert.equal(
    (
      await editable.api<
        import("@xboard/contracts").AppConfig & { app_url: string }
      >(A + "/app/fetch", 1)
    ).app_url,
    "https://api.test",
  );
  const subscription = await editable.api<SubscribeInfo>(
    U + "/getSubscribe",
    2,
  );
  assert.equal(new URL(subscription.subscribe_url).origin, "https://api.test");
  assert.ok(new URL(subscription.subscribe_url).pathname.startsWith("/feed/"));
  const allowed = await editable.request(U + "/info", 2, undefined, {
    origin: "https://client.example.test",
  });
  assert.equal(allowed.headers.get("access-control-allow-origin"), null);
  // Dynamic short paths must take precedence even if a matching asset exists.
  const short = await editable.request("/feed/index.html", 0);
  assert.equal(short.status, 403);
  assert.equal(
    ((await short.json()) as { error: { message: string } }).error.message,
    "订阅令牌无效",
  );
  const old = await editable.request("/s/invalid", 0);
  assert.match(required(old.headers.get("content-type")), /text\/html/);
  await editable.api(A + "/config/save", 1, setting(defaults));
  assert.equal(
    new URL(
      (await editable.api<SubscribeInfo>(U + "/getSubscribe", 2)).subscribe_url,
    ).origin,
    "https://api.test",
  );
  const removed = await editable.request(
    U + "/logout",
    3,
    {},
    { origin: "https://client.example.test" },
  );
  assert.equal(removed.status, 403);
  const restored = await editable.request("/s/invalid", 0);
  assert.equal(restored.status, 403);
  assert.ok(
    required(
      await editable.one<{ n: number }>(
        "SELECT COUNT(*) n FROM audit_log WHERE action='settings.save'",
      ),
    ).n >= 2,
  );
  // Serving the frontends never needs a database connection.
  await editable.run("DROP TABLE v2_settings");
  for (const path of [
    "/",
    "/admin/",
    "/admin",
    "/index.html",
    "/admin/config/system",
  ] as const) {
    const response = await editable.mf.dispatchFetch(
      "https://api.test" + path,
      { redirect: "manual" },
    );
    assert.equal(response.status, path === "/admin" ? 308 : 200);
  }
  const failedApi = await editable.request(U + "/info", 2);
  assert.equal(failedApi.status, 500);
  assert.equal(
    ((await failedApi.json()) as { error: { code: string } }).error.code,
    "internal_error",
  );
  console.log(
    "✓ admin-only D1 subscription-path updates are atomic; URLs always use the request origin, cross-origin cookies are rejected, and static assets remain independent",
  );
} finally {
  await editable.dispose();
}

const firstLogin = await harness(
  0,
  {
    ENVIRONMENT: undefined,
    ADMIN_EMAIL: "admin@example.test",
    ADMIN_PASSWORD: "secure-first-login-password",
  },
  { site: null },
);
try {
  const response = await firstLogin.request("/api/v1/passport/auth/login", 0, {
    email: "admin@example.test",
    password: "secure-first-login-password",
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(
    required(response.headers.get("set-cookie")),
    /; Secure(?:;|$)/i,
  );
  console.log(
    "✓ first deployment defaults to production and issues Secure session cookies without ENVIRONMENT",
  );
} finally {
  await firstLogin.dispose();
}
