import { Hono } from "hono";
import { templateAdminRoutes } from "./modules/templates";
import { nodeTelemetryAdminRoutes } from "./modules/node-telemetry";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { ZodError } from "zod";
import { getCookie } from "hono/cookie";
import type { AppEnv, Env } from "./env";
import { ApiError } from "./lib";
import { authRoutes, accountRoutes, userAuth, adminAuth } from "./modules/auth";
import { catalogRoutes } from "./modules/catalog";
import {
  subscriptionRoutes,
  shortSubscriptionRoutes,
  userSubscriptionRoutes,
} from "./modules/subscriptions";
import { nodeRoutes } from "./modules/node-agent";
import { nodeV2Routes } from "./modules/node-v2";
import { nodeWebSocketRoutes } from "./modules/node-websocket";
import { legacyNodeRoutes } from "./modules/node-legacy";
import { appClientRoutes, appConfigAdminRoutes } from "./modules/app-config";
import { communityRoutes } from "./modules/community";
import { operationsAdminRoutes } from "./modules/operations-admin";
import { knowledgeAdminRoutes } from "./modules/knowledge-admin";
import { adminRoutes } from "./modules/admin";
import { userAdminRoutes } from "./modules/user-admin";
import { userOperationsAdminRoutes } from "./modules/user-operations";
import {
  notificationAdminRoutes,
  notificationUserRoutes,
} from "./modules/notifications";
import { nodeAdminRoutes } from "./modules/node-admin";
import { machineAdminRoutes } from "./modules/machines";
import { renewalRoutes, renewalAdminRoutes } from "./modules/renewal";
import { xboardCompatRoutes } from "./modules/xboard-compat";
import { knowledgeRoutes } from "./modules/knowledge";
import { userTrafficRoutes, adminTrafficRoutes } from "./modules/traffic-reset";
import { scheduled } from "./jobs/scheduler";
import { serveAssets } from "./web-assets";

const app = new Hono<AppEnv>();
app.use("*", async (c, next) => {
  c.set("requestId", crypto.randomUUID());
  c.header("X-Request-Id", c.get("requestId"));
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Frame-Options", "DENY");
  c.header("Cache-Control", "no-store");
  await next();
});
app.use(
  "*",
  cors({
    origin: (origin, c) =>
      (c.env as Env).ALLOWED_ORIGINS.split(",")
        .map((s) => s.trim())
        .includes(origin)
        ? origin
        : "",
    credentials: true,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: [
      "Content-Type",
      "Authorization",
      "X-Report-Id",
      "If-None-Match",
    ],
    exposeHeaders: [
      "X-Request-Id",
      "X-Report-Id",
      "ETag",
      "subscription-userinfo",
      "X-Subscription-Skipped",
    ],
  }),
);
app.use("*", async (c, next) => {
  return bodyLimit({
    maxSize: 256 * 1024,
    onError: (c) =>
      c.json(
        {
          error: {
            code: "body_too_large",
            message: "请求体超过 256 KiB",
            request_id: c.get("requestId"),
          },
        },
        413,
      ),
  })(c, next);
});
app.use("*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (
      origin &&
      !c.env.ALLOWED_ORIGINS.split(",")
        .map((s) => s.trim())
        .includes(origin)
    )
      throw new ApiError(403, "请求来源不受信任");
    if (
      !origin &&
      getCookie(c, "xboard_session") &&
      !c.req.header("authorization")
    )
      throw new ApiError(403, "Cookie 请求必须携带 Origin");
  }
  await next();
});
app.route("/", shortSubscriptionRoutes);
app.route("/api/v1/passport", authRoutes);
app.route("/api/v1/guest", catalogRoutes);
app.route("/api/v1/guest", knowledgeRoutes);
app.route("/api/v1/client", subscriptionRoutes);
app.route("/api/v2/client", appClientRoutes);
app.route("/api/v1/server/UniProxy", nodeRoutes);
app.route("/api/v1/server/ShadowsocksTidalab", legacyNodeRoutes("shadowsocks"));
app.route("/api/v1/server/TrojanTidalab", legacyNodeRoutes("trojan"));
app.route("/api/v2/server", nodeWebSocketRoutes);
app.route("/api/v2/server", nodeV2Routes);
const user = new Hono<AppEnv>();
user.use("*", userAuth);
user.route("/", accountRoutes);
user.route("/", catalogRoutes);
user.route("/", xboardCompatRoutes);
user.route("/", knowledgeRoutes);
user.route("/", userSubscriptionRoutes);
user.route("/", communityRoutes);
user.route("/", userTrafficRoutes);
user.route("/", renewalRoutes);
user.route("/", notificationUserRoutes);
app.route("/api/v1/user", user);
const admin = new Hono<AppEnv>();
admin.use("*", userAuth, adminAuth);
admin.route("/", adminRoutes);
admin.route("/", templateAdminRoutes);
admin.route("/", nodeTelemetryAdminRoutes);
admin.route("/", userAdminRoutes);
admin.route("/", userOperationsAdminRoutes);
admin.route("/", notificationAdminRoutes);
admin.route("/", nodeAdminRoutes);
admin.route("/", appConfigAdminRoutes);
admin.route("/", machineAdminRoutes);
admin.route("/", renewalAdminRoutes);
admin.route("/", adminTrafficRoutes);
admin.route("/", operationsAdminRoutes);
admin.route("/", knowledgeAdminRoutes);
app.route("/api/v2/admin", admin);
app.notFound((c) =>
  c.json(
    {
      error: {
        code: "not_found",
        message: "接口不存在",
        request_id: c.get("requestId"),
      },
    },
    404,
  ),
);
app.onError((error, c) => {
  if (error instanceof ApiError)
    return c.json(
      {
        error: {
          code: error.code,
          message: error.message,
          request_id: c.get("requestId"),
        },
      },
      error.status,
    );
  if (error instanceof ZodError)
    return c.json(
      {
        error: {
          code: "validation_error",
          message: error.issues
            .map((i) => i.path.join(".") + ": " + i.message)
            .join("; "),
          request_id: c.get("requestId"),
        },
      },
      422,
    );
  const conflicts: Record<string, string> = {
    user_archived: "用户已归档，不能恢复权益或修改凭据",
    user_history_protected: "用户历史记录受保护，请使用归档操作",
    plan_capacity_exhausted: "套餐名额已满，请选择其他套餐或等待名额释放",
    service_version_changed: "用户权益已变化，请刷新详情并重新确认",
    invalid_service_actor: "需要有效的管理员身份",
    manual_reset_ineligible: "用户无有效权益或已停用，无法人工重置",
    invalid_reset_actor: "人工重置需要有效管理员及完整原因",
  };
  const conflict = Object.entries(conflicts).find(([code]) =>
    error.message.includes(code),
  );
  if (conflict)
    return c.json(
      {
        error: {
          code: conflict[0],
          message: conflict[1],
          request_id: c.get("requestId"),
        },
      },
      409,
    );
  if (error.message.includes("SQLITE_CONSTRAINT")) {
    const conflict = error.message.includes("UNIQUE");
    return c.json(
      {
        error: {
          code: conflict ? "conflict" : "constraint_violation",
          message: conflict
            ? "该记录已存在"
            : "关联记录不存在或数值超出允许范围",
          request_id: c.get("requestId"),
        },
      },
      conflict ? 409 : 422,
    );
  }
  // Never log URLs, bodies, SQL values, subscription tokens, or provider responses.
  console.error(
    JSON.stringify({
      event: "request_failed",
      request_id: c.get("requestId"),
      kind: error.name,
    }),
  );
  return c.json(
    {
      error: {
        code: "internal_error",
        message: "服务暂时不可用",
        request_id: c.get("requestId"),
      },
    },
    500,
  );
});
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const path = url.pathname;
    // Resolve the deployed hostname per request; never mutate shared bindings or
    // trust Origin/forwarded headers when deriving subscription URLs and CORS.
    const origin = env.APP_URL || env.API_URL || url.origin;
    const requestEnv = {
      ...env,
      APP_URL: env.APP_URL || origin,
      API_URL: env.API_URL || origin,
      ALLOWED_ORIGINS: env.ALLOWED_ORIGINS || origin,
    };
    const shortPrefix = "/" + (env.SUBSCRIBE_PATH ?? "s");
    // API and Cron share this Worker with both frontends; no cross-Worker proxy.
    return path === "/api" ||
      path.startsWith("/api/") ||
      path === shortPrefix ||
      path.startsWith(shortPrefix + "/")
      ? app.fetch(request, requestEnv, ctx)
      : serveAssets(request, requestEnv);
  },
  scheduled: (_event: ScheduledController, env: Env, ctx: ExecutionContext) =>
    ctx.waitUntil(scheduled(env)),
} satisfies ExportedHandler<Env>;
