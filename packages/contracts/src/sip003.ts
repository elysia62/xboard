import { z } from "./validation";

const host = z
  .string()
  .max(253)
  .refine((value) => {
    if (value === "") return true;
    // JavaScript's $ also matches before a final newline; reject every non-host
    // character before testing domain labels. Scoped IPv6 addresses are not portable.
    if (/[^A-Za-z0-9.:-]/.test(value)) return false;
    if (z.ipv4().safeParse(value).success || z.ipv6().safeParse(value).success)
      return true;
    return (
      /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(
        value,
      ) && !/^[0-9.]+$/.test(value)
    );
  }, "SIP003 Host 须为 ASCII 域名或 IP，不含端口和方括号");

// A typed, public subset: never accept executable names, arbitrary flags or key paths.
export const sip003Settings = z
  .strictObject({
    enabled: z.boolean().default(false),
    host: host.default(""),
    path: z
      .string()
      .max(1024)
      .refine(
        (value) =>
          value.startsWith("/") &&
          !/[^A-Za-z0-9/_.~!$&'()*+,;=:@-]/.test(value),
        "SIP003 路径须为普通 ASCII 绝对路径，不含查询、百分号编码或片段",
      )
      .default("/"),
    tls: z.boolean().default(false),
    mux: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && !value.host)
      ctx.addIssue({
        code: "custom",
        path: ["host"],
        message: "启用 SIP003 时请填写 Host",
      });
    if (
      !value.enabled &&
      (value.host || value.path !== "/" || value.tls || !value.mux)
    )
      ctx.addIssue({
        code: "custom",
        message: "关闭 SIP003 时请清空自定义参数",
      });
  });
export type Sip003Settings = z.infer<typeof sip003Settings>;

const escapeOption = (value: string) => value.replace(/[\\;=]/g, "\\$&");
export function sip003Options(value: Sip003Settings): string {
  return [
    "mode=websocket",
    "host=" + escapeOption(value.host),
    "path=" + escapeOption(value.path),
    "mux=" + (value.mux ? "1" : "0"),
    ...(value.tls ? ["tls"] : []),
  ].join(";");
}

/** Strict upstream adapter, including SIP003 escaping and duplicate detection. */
export function parseSip003(plugin: unknown, options: unknown): Sip003Settings {
  if (plugin == null || plugin === "") {
    if (options != null && options !== "")
      throw new Error("plugin_opts requires plugin");
    return sip003Settings.parse({});
  }
  if (plugin !== "v2ray-plugin")
    throw new Error("Only v2ray-plugin WebSocket/WSS is supported");
  if (options == null) options = "";
  if (typeof options !== "string" || options.length > 4096)
    throw new Error("plugin_opts must be a string of at most 4096 characters");
  const pairs = new Map<string, string | null>();
  let key = "",
    value = "",
    inValue = false,
    escaped = false;
  const push = () => {
    if (!key || pairs.has(key))
      throw new Error("Empty or duplicate SIP003 option");
    if (!["mode", "host", "path", "mux", "tls"].includes(key))
      throw new Error("Unsupported SIP003 option");
    pairs.set(key, inValue ? value : null);
    key = value = "";
    inValue = false;
  };
  for (const character of options) {
    if (escaped) {
      if (!"\\;=".includes(character)) throw new Error("Invalid SIP003 escape");
      if (inValue) value += character;
      else key += character;
      escaped = false;
    } else if (character === "\\") escaped = true;
    else if (character === ";") push();
    else if (character === "=" && !inValue) inValue = true;
    else if (inValue) value += character;
    else key += character;
  }
  if (escaped) throw new Error("Incomplete SIP003 escape");
  if (key || value || inValue) push();
  if (pairs.has("mode") && pairs.get("mode") !== "websocket")
    throw new Error("Only SIP003 mode=websocket is supported");
  if (pairs.has("tls") && pairs.get("tls") !== null)
    throw new Error("SIP003 tls is a flag, not a boolean string");
  const mux = pairs.get("mux");
  if (mux !== undefined && mux !== null && mux !== "0" && mux !== "1")
    throw new Error("SIP003 mux accepts only 0 or 1");
  for (const field of ["host", "path"])
    if (pairs.has(field) && pairs.get(field) === null)
      throw new Error("SIP003 host/path requires a value");
  return sip003Settings.parse({
    enabled: true,
    host: pairs.get("host") ?? "cloudfront.com",
    path: pairs.get("path") ?? "/",
    tls: pairs.has("tls"),
    mux: mux !== "0",
  });
}
