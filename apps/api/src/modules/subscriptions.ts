import { Hono, type Context } from "hono";
import {
  format,
  protocol,
  templateFormat,
  subscriptionPath,
  subscriptionUrl,
  type SubscriptionNode,
  type SubscriptionOutput,
  type UserNodeStatus,
} from "@xboard/contracts";
import type { ServerRow, UserRow } from "@xboard/database";
import { generate_subscription } from "@xboard/wasm/worker";
import type { AppEnv, Env } from "../env";
import { activeTemplates } from "./templates";
import { readProtocolSettings } from "../lib/node-protocol";
import { REVISION_CACHE_TTL } from "../lib/cache-policy";
import { prepareTraffic } from "../lib/node-traffic";
import {
  ApiError,
  available,
  db,
  digest,
  matchesEtag,
  now,
  userColumns,
} from "../lib";

export function publicNode(s: ServerRow): SubscriptionNode {
  const p = readProtocolSettings(s.protocol_settings);
  return {
    id: s.id,
    subscription_id: s.subscription_id,
    name: s.name,
    protocol: protocol.parse(s.type),
    host: s.host,
    port: s.port,
    tags: JSON.parse(s.tags) as string[],
    tls: p.tls,
    transport: p.transport,
    cipher: p.cipher,
    flow: p.flow,
    ...(p.multiplex.enabled ? { multiplex: p.multiplex } : {}),
    ...(s.type === "vless" && p.encryption.enabled
      ? { encryption: p.encryption.encryption }
      : {}),
    ...(s.type === "shadowsocks" && p.cipher.startsWith("2022-")
      ? { ss2022: p.ss2022 }
      : {}),
    ...(s.type === "shadowsocks" && p.sip003.enabled
      ? { sip003: p.sip003 }
      : {}),
    ...(s.type === "hysteria2" ? { hysteria2: p.hysteria2 } : {}),
    ...(s.type === "tuic" ? { tuic: p.tuic } : {}),
    ...(s.type === "anytls"
      ? {
          anytls: {
            idle_session_check_interval: p.anytls.idle_session_check_interval,
            idle_session_timeout: p.anytls.idle_session_timeout,
            min_idle_session: p.anytls.min_idle_session,
          },
        }
      : {}),
  };
}
// Both subscription output and live status obey the same group and quota rules.
const visibleNodeFilter = `g.group_id=? AND s.show=1 AND s.enabled=1 AND s.deleted_at IS NULL
 AND (s.transfer_enable=0 OR NOT EXISTS(SELECT 1 FROM node_traffic t WHERE t.node_id=COALESCE(s.parent_id,s.id) AND t.u>=s.transfer_enable-t.d))
 AND (s.parent_id IS NULL OR EXISTS(SELECT 1 FROM v2_server p WHERE p.id=s.parent_id AND p.enabled=1 AND p.deleted_at IS NULL))`;

export async function visibleNodeStatus(
  env: Env,
  user: UserRow,
): Promise<UserNodeStatus[]> {
  if (!available(user)) return [];
  const time = now();
  const rows = await db(env).all<
    Pick<
      ServerRow,
      | "id"
      | "name"
      | "tags"
      | "rate_bps"
      | "rate_time_enable"
      | "rate_time_ranges"
    > & { last_seen_at: number | null }
  >(
    `SELECT s.id,s.name,s.tags,s.rate_bps,s.rate_time_enable,s.rate_time_ranges,n.last_seen_at
     FROM v2_server s JOIN server_group_members g ON g.server_id=s.id
     LEFT JOIN node_status n ON n.node_id=COALESCE(s.parent_id,s.id)
     WHERE ${visibleNodeFilter} ORDER BY s.sort,s.id LIMIT 2001`,
    [user.group_id],
  );
  if (rows.length > 2000) throw new ApiError(413, "节点数量超过单次订阅上限");
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    tags: JSON.parse(row.tags) as string[],
    online:
      row.last_seen_at !== null &&
      Number.isSafeInteger(row.last_seen_at) &&
      row.last_seen_at > time - 300 &&
      row.last_seen_at <= time,
    rate_bps: prepareTraffic({}, row, time).rate_bps,
  }));
}

export async function visibleNodes(
  env: Env,
  user: UserRow,
  revision: number,
): Promise<SubscriptionNode[]> {
  const key = "nodes:v11:" + revision + ":" + user.group_id;
  try {
    const cached = await env.CACHE.get<SubscriptionNode[]>(key, "json");
    if (cached) return cached;
  } catch {
    /* Cache outages must not hide authoritative data. */
  }
  const rows = await db(env).all<ServerRow>(
    `SELECT s.* FROM v2_server s JOIN server_group_members g ON g.server_id=s.id WHERE ${visibleNodeFilter} ORDER BY s.sort,s.id LIMIT 2001`,
    [user.group_id],
  );
  if (rows.length > 2000) throw new ApiError(413, "节点数量超过单次订阅上限");
  const result = rows.map(publicNode);
  try {
    await env.CACHE.put(key, JSON.stringify(result), {
      expirationTtl: REVISION_CACHE_TTL,
    });
  } catch {
    /* best effort cache */
  }
  return result;
}
const split = (s: string | undefined) =>
  (s ?? "")
    .split(/[|,｜]/)
    .map((s) => s.trim())
    .filter(Boolean);
export const subscriptionRoutes = new Hono<AppEnv>();
interface CachedSubscription {
  output: SubscriptionOutput;
  etag: string;
}
async function subscribe(c: Context<AppEnv>, token: string | undefined) {
  if (!token || !/^[a-f0-9]{32,64}$/i.test(token))
    throw new ApiError(403, "订阅令牌无效");
  // Authorization and revision are always read from D1, even on a content-cache hit.
  const user = await db(c.env).first<
    UserRow & {
      node_revision: number;
      template_revision: number;
      show_info: number;
      show_protocol: number;
    }
  >(
    `SELECT ${userColumns},r.value AS node_revision,tr.value AS template_revision,
      COALESCE((SELECT json_extract(value,'$') FROM v2_settings WHERE key='show_info_to_server_enable'),0) AS show_info,
      COALESCE((SELECT json_extract(value,'$') FROM v2_settings WHERE key='show_protocol_to_server_enable'),0) AS show_protocol FROM v2_user u CROSS JOIN revisions r CROSS JOIN revisions tr WHERE u.token=? AND r.key='nodes' AND tr.key='subscription_templates'`,
    [token],
  );
  if (!user || !available(user))
    throw new ApiError(403, "订阅已到期、流量耗尽或账户不可用");
  const ua = (c.req.header("user-agent") ?? "").toLowerCase();
  const aliases: Record<string, string> = {
    "sing-box": "sing_box",
    singbox: "sing_box",
    quantumult: "quantumult_x",
    quantumultx: "quantumult_x",
    "quantumult-x": "quantumult_x",
    "quantumult x": "quantumult_x",
    "quantumult%20x": "quantumult_x",
    mihomo: "clashmeta",
    "clash.meta": "clashmeta",
    v2ray: "base64",
    sip008: "shadowsocks",
  };
  const metaClient = ua.includes("mihomo") || /clash[. -]?meta/.test(ua);
  const flag = (
    c.req.query("flag") ??
    c.req.query("format") ??
    (ua.includes("sing-box")
      ? "sing_box"
      : ua.includes("stash")
        ? "stash"
        : ua.includes("loon")
          ? "loon"
          : ua.includes("surfboard")
            ? "surfboard"
            : ua.includes("shadowrocket")
              ? "shadowrocket"
              : metaClient
                ? "clashmeta"
                : ua.includes("clash")
                  ? "clash"
                  : ua.includes("surge")
                    ? "surge"
                    : ua.includes("quantumult")
                      ? "quantumult_x"
                      : "base64")
  ).toLowerCase();
  const target = format.parse(aliases[flag] ?? flag);
  const include = split(c.req.query("filter")),
    exclude = split(c.req.query("exclude"));
  const requestedTypes = split(c.req.query("types"));
  const auto = requestedTypes.length === 1 && requestedTypes[0] === "auto";
  const types = (auto ? [] : requestedTypes)
    .filter((v) => v !== "all")
    .map((v) =>
      protocol.parse(
        v === "hysteria" ? "hysteria2" : v === "v2ray" ? "vmess" : v,
      ),
    );
  if (
    include.length > 20 ||
    exclude.length > 20 ||
    [...include, ...exclude].some((v) => v.length > 100)
  )
    throw new ApiError(422, "过滤条件过多或过长");
  // Arbitrary filters can create unbounded personalized cache keys. Render those
  // requests directly while reusing the shared, revisioned node projection.
  const key =
    include.length ||
    exclude.length ||
    types.length ||
    (user.show_info && target !== "shadowsocks")
      ? null
      : "subscription:v16:" +
        (await digest(
          JSON.stringify([
            user.id,
            user.config_version,
            user.node_revision,
            user.template_revision,
            user.show_protocol,
            user.group_id,
            target,
            include,
            exclude,
            types,
          ]),
        ));
  let cached: CachedSubscription | null = null;
  if (key) {
    try {
      cached = await c.env.CACHE.get<CachedSubscription>(key, "json");
    } catch {
      /* fall through */
    }
  }
  const cacheHit = cached !== null;
  if (!cached) {
    const nodes = await visibleNodes(c.env, user, user.node_revision);
    const profile = templateFormat.options.some((format) => format === target)
      ? await db(c.env).first<{ content: string }>(
          "SELECT content FROM v2_subscribe_templates WHERE format=? AND enabled=1",
          [target],
        )
      : null;
    const information: string[] = [];
    if (user.show_info && target !== "shadowsocks") {
      const remaining = user.transfer_enable - user.u - user.d;
      const unit = [
        [2 ** 30, "GB"],
        [2 ** 20, "MB"],
        [1024, "KB"],
      ] as const;
      const [scale, suffix] = unit.find(([scale]) => remaining > scale) ?? [
        1,
        "B",
      ];
      information.push(
        `剩余流量：${Number((remaining / scale).toFixed(2))} ${suffix}`,
      );
      const days =
        user.next_reset_at === null
          ? 0
          : Math.ceil((user.next_reset_at - now()) / 86400);
      if (days > 0) information.push(`距离下次重置剩余：${days} 天`);
      const expiry =
        user.expired_at === null
          ? "长期有效"
          : new Date(user.expired_at * 1000).toISOString().slice(0, 10);
      information.push("套餐到期：" + expiry);
    }
    let output: SubscriptionOutput;
    try {
      output = JSON.parse(
        generate_subscription(
          JSON.stringify({
            format: target,
            credential: user.uuid,
            user_id: user.id,
            information_labels: information,
            show_protocol: !!user.show_protocol,
            nodes,
            include,
            exclude,
            types,
            ...(profile ? { template: JSON.parse(profile.content) } : {}),
          }),
        ),
      ) as SubscriptionOutput;
    } catch (e) {
      throw new ApiError(
        422,
        e instanceof Error ? e.message : "订阅模板无法用于当前线路",
        "invalid_subscription_template",
      );
    }
    // Hash large profiles once per render, not again for every cached/304 response.
    cached = { output, etag: '"' + (await digest(output.content)) + '"' };
  }
  const { output } = cached;
  let { etag } = cached;
  if (output.count === 0)
    throw new ApiError(
      422,
      "没有匹配且兼容当前客户端的线路，请调整格式或过滤条件",
    );
  if (!cacheHit && key) {
    // Failed/empty profiles never consume persistent personalized cache writes.
    c.executionCtx.waitUntil(
      c.env.CACHE.put(key, JSON.stringify(cached), {
        expirationTtl: REVISION_CACHE_TTL,
      }).catch(() => {}),
    );
  }
  // Only the static server list is cached. SIP008 clients read usage from the
  // JSON body, so attach the authoritative counters before evaluating the ETag.
  let content = output.content;
  if (target === "shadowsocks") {
    content = JSON.stringify({
      ...(JSON.parse(content) as Record<string, unknown>),
      bytes_used: user.u + user.d,
      bytes_remaining: user.transfer_enable - user.u - user.d,
    });
    etag = '"' + (await digest(content)) + '"';
  }
  const headers: Record<string, string> = {
    "Content-Type": output.content_type + "; charset=utf-8",
    "Cache-Control": "private, no-store",
    ETag: etag,
    "subscription-userinfo":
      "upload=" +
      user.u +
      "; download=" +
      user.d +
      "; total=" +
      user.transfer_enable +
      (user.expired_at === null ? "" : "; expire=" + user.expired_at),
    "profile-update-interval": "6",
    "X-Subscription-Skipped": String(output.warnings.length),
    "X-Subscription-Template-Revision": String(user.template_revision),
    "Content-Disposition":
      'inline; filename="subscription.' +
      (target === "clash" || target === "clashmeta" || target === "stash"
        ? "yaml"
        : target === "sing_box" || target === "shadowsocks"
          ? "json"
          : "txt") +
      '"',
  };
  // Hono merges headers set by middleware over a returned Response.
  c.header("Cache-Control", "private, no-store");
  if (matchesEtag(c.req.header("if-none-match"), etag))
    return new Response(null, { status: 304, headers });
  return new Response(content, { headers });
}
subscriptionRoutes.get("/subscribe", (c) => subscribe(c, c.req.query("token")));

export const shortSubscriptionRoutes = new Hono<AppEnv>();
shortSubscriptionRoutes.use("*", async (c, next) => {
  const prefix = "/" + subscriptionPath(c.get("site").subscribe_path);
  const path = new URL(c.req.url).pathname;
  if (path !== prefix && !path.startsWith(prefix + "/")) return next();
  // Examine the raw path, not decoded Hono parameters. Encoded separators and
  // ambiguous tokens must never fall through to the SPA or select another user.
  const token = path.slice(prefix.length + 1);
  if (!token || token.includes("/")) throw new ApiError(404, "订阅地址不存在");
  if (!["GET", "HEAD"].includes(c.req.method)) {
    c.header("Allow", "GET, HEAD");
    return c.json(
      {
        error: {
          code: "method_not_allowed",
          message: "订阅地址仅支持 GET / HEAD",
          request_id: c.get("requestId"),
        },
      },
      405,
    );
  }
  if (c.req.queries("token") !== undefined)
    throw new ApiError(422, "短订阅地址不能同时包含 token 查询参数");
  return subscribe(c, token);
});

export const userSubscriptionRoutes = new Hono<AppEnv>();
userSubscriptionRoutes.get("/subscribe/templates", async (c) =>
  c.json({ data: await activeTemplates(c.env) }),
);
userSubscriptionRoutes.get("/getSubscribe", (c) =>
  c.json({
    data: {
      subscribe_url: subscriptionUrl(
        c.get("site").api_url,
        c.get("user").token,
        c.get("site").subscribe_path,
      ),
      uuid: c.get("user").uuid,
      transfer_enable: c.get("user").transfer_enable,
      u: c.get("user").u,
      d: c.get("user").d,
      expired_at: c.get("user").expired_at,
    },
  }),
);
userSubscriptionRoutes.get("/server/fetch", async (c) => {
  const user = c.get("user");
  if (!available(user)) return c.json({ data: [] });
  const revision = await db(c.env).first<{ value: number }>(
    "SELECT value FROM revisions WHERE key='nodes'",
  );
  return c.json({
    data: await visibleNodes(c.env, user, revision?.value ?? 0),
  });
});
userSubscriptionRoutes.get("/server/status", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.json({ data: await visibleNodeStatus(c.env, c.get("user")) });
});
userSubscriptionRoutes.get("/stat/getTrafficLog", async (c) =>
  c.json({
    data: await db(c.env).all(
      `SELECT day AS record_at,rate_bps/10000.0 AS server_rate,
        SUM(raw_u) AS raw_u,SUM(raw_d) AS raw_d,SUM(u) AS u,SUM(d) AS d
       FROM user_traffic_daily WHERE user_id=? AND day>=? AND day<?
       GROUP BY day,rate_bps ORDER BY day DESC,rate_bps`,
      [
        c.get("user").id,
        Math.floor(now() / 86400) * 86400 - 29 * 86400,
        (Math.floor(now() / 86400) + 1) * 86400,
      ],
    ),
  }),
);
