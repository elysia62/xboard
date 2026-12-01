import { Hono } from "hono";
import { z } from "zod";
import { id, safeInt, protocolSettings } from "@xboard/contracts";
import type { AppEnv } from "../env";
import { ApiError, body, digest, matchesEtag } from "../lib";
import {
  authenticateNode,
  nodeUserList,
  touchNode,
  ingestNodeUpdate,
} from "./node-agent";

/** Tidalab wire adapters share authorization, atomic traffic ingestion and retry identity. */
export function legacyNodeRoutes(protocol: "shadowsocks" | "trojan") {
  const routes = new Hono<AppEnv>();
  routes.use("*", async (c, next) => {
    if (c.req.query("machine_id") !== undefined)
      throw new ApiError(422, "机器鉴权使用 V2 接口");
    for (const key of ["node_id", "token"])
      if ((c.req.queries(key)?.length ?? 0) > 1)
        throw new ApiError(422, "节点认证参数不能重复");
    const bearer = c.req.header("authorization"),
      supplied = c.req.query("token"),
      nodeId = c.req.query("node_id");
    if (bearer && !/^Bearer\s+\S+$/i.test(bearer))
      throw new ApiError(403, "节点鉴权失败");
    const token = bearer?.replace(/^Bearer\s+/i, "") ?? supplied ?? "";
    if (
      !/^[1-9]\d*$/.test(nodeId ?? "") ||
      (supplied !== undefined && supplied !== token)
    )
      throw new ApiError(403, "节点鉴权失败");
    const node = await authenticateNode(c.env, Number(nodeId), token);
    if (node.type !== protocol) throw new ApiError(422, "节点协议不匹配");
    const settings = protocolSettings.parse(JSON.parse(node.protocol_settings));
    // These legacy agents cannot express modern transport wrappers or SS2022 multi-user keys.
    if (
      !["", "tcp"].includes(settings.transport.kind) ||
      settings.cipher.startsWith("2022-") ||
      settings.sip003.enabled ||
      settings.tls.ech.enabled ||
      settings.multiplex.enabled ||
      settings.node.kernel_type ||
      settings.node.custom_outbounds.length ||
      settings.node.custom_routes.length ||
      settings.node.cert_config !== null
    )
      throw new ApiError(422, "此节点配置需要 UniProxy 或 V2 节点端");
    c.set("node", node);
    await next();
    // Conditional reads are valid heartbeats; writes keep ingest's replay semantics.
    if (c.req.method === "GET" && (c.res.ok || c.res.status === 304))
      await touchNode(c.env, node);
  });
  routes.get("/user", async (c) => {
    const node = c.get("node"),
      settings = protocolSettings.parse(JSON.parse(node.protocol_settings));
    const users = await nodeUserList(c.env, node);
    const data = users.map(({ uuid, ...user }) =>
      protocol === "trojan"
        ? { ...user, trojan_user: { password: uuid } }
        : {
            id: user.id,
            port: node.server_port,
            cipher: settings.cipher,
            secret: uuid,
          },
    );
    const etag = '"' + (await digest(JSON.stringify(data))) + '"';
    c.header("ETag", etag);
    if (matchesEtag(c.req.header("if-none-match"), etag))
      return c.body(null, 304);
    return c.json({ ...(protocol === "trojan" ? { msg: "ok" } : {}), data });
  });
  routes.post("/submit", async (c) => {
    const rows = await body(
      c,
      z
        .array(z.strictObject({ user_id: id, u: safeInt, d: safeInt }))
        .max(500)
        .refine(
          (values) =>
            new Set(values.map((v) => v.user_id)).size === values.length,
          "用户编号不能重复",
        ),
    );
    const report = await ingestNodeUpdate(
      c.env,
      c.get("node"),
      {
        traffic: Object.fromEntries(
          rows.map((row) => [row.user_id, [row.u, row.d]]),
        ),
      },
      c.req.header("x-report-id"),
    );
    c.header("X-Report-Id", report);
    return c.json({ ret: 1, msg: "ok" });
  });
  if (protocol === "trojan")
    routes.get("/config", (c) => {
      const node = c.get("node"),
        settings = protocolSettings.parse(JSON.parse(node.protocol_settings));
      const localPort = z.coerce
        .number()
        .int()
        .min(1)
        .max(65535)
        .parse(c.req.query("local_port"));
      return c.json({
        run_type: "server",
        local_addr: "0.0.0.0",
        local_port: node.server_port,
        remote_addr: "127.0.0.1",
        remote_port: 80,
        password: [],
        ssl: {
          cert: "/root/.cert/server.crt",
          key: "/root/.cert/server.key",
          sni: settings.tls.server_name || node.host,
        },
        api: { enabled: true, api_addr: "127.0.0.1", api_port: localPort },
      });
    });
  return routes;
}
