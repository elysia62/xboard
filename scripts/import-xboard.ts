import {
  createHash,
  randomBytes,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";
import { mkdir, mkdtemp, open, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  emailAddress,
  planInput,
  serverInput,
  serverGroupName,
  nodeRouteInput,
  rateTimeRanges,
  xhttpExtraSettings,
  nodeIntervalSettings,
  parseSip003,
  normalizeHysteriaPorts,
  multiplexSettings,
  nodeConfigSettings,
  VLESS_CONFIG_MAX_LENGTH,
} from "../packages/contracts/src/index";
import { apiConfig, quoteSql, root, schemaPath } from "./common";
import {
  initSync,
  normalize_ech_config,
  validate_ech_keypair,
  validate_vless_keypair,
} from "../packages/wasm/generated/xboard_wasm.js";

type Row = Record<string, unknown>;
type SqlValue = string | number | null;
type Issue = {
  severity: "warning" | "error";
  code: string;
  path: string;
  message: string;
};
type Options = {
  input: string;
  output?: string;
  apply: boolean;
  local: boolean;
  persistTo?: string;
  allowUnmapped: boolean;
  allowPasswordReset: boolean;
};
const MAX_TIME = 7_258_118_400; // 2200-01-01: milliseconds are never accepted as seconds.
const LIMIT = 50_000;
const issues: Issue[] = [];
const warn = (code: string, path: string, message: string) =>
  issues.push({ severity: "warning", code, path, message });
function fail(path: string, message: string): never {
  throw new Error(`${path}: ${message}`);
}
function record(value: unknown, path: string): Row {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(path, "expected a JSON object");
  return value as Row;
}
function json(value: unknown, path: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fail(path, "invalid JSON column");
  }
}
function number(
  value: unknown,
  path: string,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    fail(path, `expected an integer from ${min} through ${max}`);
  return value;
}
function nullableId(value: unknown, path: string): number | null {
  return value === null || value === undefined
    ? null
    : number(value, path, 1, 2_147_483_647);
}
function text(value: unknown, path: string, max = 4000): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    fail(path, `expected a string of at most ${max} characters without NUL`);
  return value;
}
function bool(value: unknown, path: string, fallback = false): boolean {
  if (value === null || value === undefined) return fallback;
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0") return false;
  return fail(path, "expected boolean or 0/1");
}
function timestamp(value: unknown, path: string): number {
  return number(value, path, 0, MAX_TIME);
}
function nullableTime(value: unknown, path: string): number | null {
  return value == null ? null : timestamp(value, path);
}
function decimalScale(value: unknown, scale: number, path: string): number {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !/^\d+(?:\.\d{1,9})?$/.test(String(value))
  )
    fail(
      path,
      "expected a nonnegative decimal with at most 9 fractional digits",
    );
  const [whole, fraction = ""] = String(value).split(".");
  const divisor = 10n ** BigInt(fraction.length);
  const result =
    (BigInt(whole!) * divisor + BigInt(fraction || "0")) * BigInt(scale);
  if (result % divisor || result / divisor > BigInt(Number.MAX_SAFE_INTEGER))
    fail(
      path,
      "conversion must produce an exact safe integer; no rounding is allowed",
    );
  return Number(result / divisor);
}
function list(value: unknown, path: string): unknown[] {
  const parsed = json(value, path);
  if (!Array.isArray(parsed))
    fail(path, "expected an array (or a JSON array column)");
  return parsed;
}
class Fields {
  readonly row: Row;
  readonly seen = new Set<string>();
  constructor(
    value: unknown,
    readonly path: string,
  ) {
    this.row = record(value, path);
  }
  take(key: string): unknown {
    this.seen.add(key);
    return this.row[key];
  }
  nested(key: string): Fields {
    const value = this.take(key);
    return new Fields(
      value == null ? {} : json(value, `${this.path}.${key}`),
      `${this.path}.${key}`,
    );
  }
  finish(): void {
    for (const key of Object.keys(this.row))
      if (!this.seen.has(key))
        warn(
          "unmapped_field",
          `${this.path}.${key}`,
          "Not imported. Review the original value in the protected source export.",
        );
  }
}
const RESET_METHODS = [
  "first_day_month",
  "monthly",
  "never",
  "first_day_year",
  "yearly",
] as const;
function resetMethod(
  value: unknown,
  path: string,
  fallback?: number,
): (typeof RESET_METHODS)[number] | "inherit" {
  if (value == null && fallback === undefined) return "inherit";
  return RESET_METHODS[number(value ?? fallback, path, 0, 4)]!;
}
function supportedHash(hash: string): boolean {
  const bcrypt = /^\$2[aby]\$(\d{2})\$[./A-Za-z0-9]{53}$/.exec(hash);
  if (bcrypt) {
    const alphabet =
      "./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    return (
      Number(bcrypt[1]) >= 4 &&
      Number(bcrypt[1]) <= 14 &&
      alphabet.indexOf(hash[28]!) % 16 === 0 &&
      alphabet.indexOf(hash[59]!) % 4 === 0
    );
  }
  const argon =
    /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(
      hash,
    );
  if (!argon) return false;
  const salt = Buffer.from(argon[4]!, "base64"),
    digest = Buffer.from(argon[5]!, "base64");
  return (
    Number(argon[1]) >= 19_456 &&
    Number(argon[1]) <= 65_536 &&
    Number(argon[2]) >= 2 &&
    Number(argon[2]) <= 4 &&
    Number(argon[3]) >= 1 &&
    Number(argon[3]) <= 4 &&
    salt.length >= 8 &&
    salt.length <= 64 &&
    digest.length === 32 &&
    salt.toString("base64").replace(/=+$/, "") === argon[4] &&
    digest.toString("base64").replace(/=+$/, "") === argon[5]
  );
}
function disabledHash(): string {
  // A random 256-bit digest has no known password. Recovery replaces it with a real password hash.
  return `$argon2id$v=19$m=19456,t=2,p=1$${randomBytes(16).toString("base64url").replaceAll("-", "+").replaceAll("_", "/")}$${randomBytes(32).toString("base64url").replaceAll("-", "+").replaceAll("_", "/")}`;
}
function insert(table: string, row: Record<string, SqlValue>): string {
  return `INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES(${Object.values(
    row,
  )
    .map((v) =>
      v === null ? "NULL" : typeof v === "number" ? String(v) : quoteSql(v),
    )
    .join(",")});`;
}
function options(args: string[]): Options {
  const result: Options = {
    input: "",
    apply: false,
    local: false,
    allowUnmapped: false,
    allowPasswordReset: false,
  };
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (seen.has(flag)) fail(flag, "duplicate option");
    seen.add(flag);
    if (["--input", "--out", "--persist-to"].includes(flag)) {
      const value = args[++i];
      if (!value || value.startsWith("--")) fail(flag, "requires a path");
      if (flag === "--input") result.input = resolve(value);
      else if (flag === "--out") result.output = resolve(value);
      else result.persistTo = resolve(value);
    } else if (flag === "--apply") result.apply = true;
    else if (flag === "--local") result.local = true;
    else if (flag === "--allow-unmapped") result.allowUnmapped = true;
    else if (flag === "--allow-password-reset")
      result.allowPasswordReset = true;
    else
      fail(flag, "unknown option; remote import is intentionally unsupported");
  }
  if (!result.input) fail("--input", "required; see docs/migration.md");
  if (result.apply !== result.local)
    fail(
      "arguments",
      "writing requires both --apply and --local; dry-run uses neither",
    );
  if (result.persistTo && !result.apply)
    fail("--persist-to", "only valid with --apply --local");
  return result;
}
function serverSettings(
  row: Fields,
  type: string,
  createdAt: number | undefined,
  hoppingPorts: string,
): ReturnType<typeof serverInput.parse>["protocol_settings"] {
  const p = row.nested("protocol_settings"),
    path = p.path;
  // Source fields are node-only. Never let --allow-unmapped discard egress or
  // certificate semantics, and never place them in public subscription data.
  const kernelType = row.take("kernel_type") ?? "";
  const customOutbounds = row.take("custom_outbounds");
  const customRoutes = row.take("custom_routes");
  const certConfig = row.take("cert_config");
  const unsupportedRules = row.take("custom_route_rules");
  const kernelLogLevel = row.take("kernel_log_level");
  if (
    unsupportedRules != null &&
    list(unsupportedRules, row.path + ".custom_route_rules").length
  )
    fail(
      row.path + ".custom_route_rules",
      "Structured custom route rules require explicit conversion to the selected kernel's native rules",
    );
  if (kernelLogLevel != null && kernelLogLevel !== "")
    fail(
      row.path + ".kernel_log_level",
      "Kernel logging remains managed on the node",
    );
  if (Object.hasOwn(p.row, "node"))
    fail(
      path + ".node",
      "Export node-only fields at the server top level; do not mix source and target contracts",
    );
  const nodeResult = nodeConfigSettings.safeParse({
    kernel_type: kernelType,
    custom_outbounds:
      customOutbounds == null
        ? []
        : json(customOutbounds, row.path + ".custom_outbounds"),
    custom_routes:
      customRoutes == null
        ? []
        : json(customRoutes, row.path + ".custom_routes"),
    cert_config:
      certConfig == null ? null : json(certConfig, row.path + ".cert_config"),
  });
  if (!nodeResult.success)
    fail(
      row.path + ".node",
      "Invalid node configuration: check explicit kernel, outbound tags/references, supported native rules and certificate mode fields",
    );
  for (const key of ["mieru", "traffic_pattern"])
    if (Object.hasOwn(p.row, key))
      fail(path + "." + key, "Mieru settings cannot be imported");
  if (["socks", "http"].includes(type)) {
    // These alter endpoint/auth/transport semantics; --allow-unmapped must not
    // turn them into a different, apparently successful proxy configuration.
    for (const key of [
      "username",
      "password",
      "path",
      "headers",
      "udp_over_tcp",
    ]) {
      const value = p.take(key);
      if (
        value != null &&
        value !== "" &&
        value !== false &&
        value !== 0 &&
        value !== "0" &&
        !(
          typeof value === "object" &&
          !Array.isArray(value) &&
          Object.keys(value).length === 0
        )
      )
        fail(
          path + "." + key,
          "Unsupported proxy override; per-user UUID authentication and native transport must be preserved",
        );
    }
  }
  const tlsRaw = p.take("tls"),
    tlsMode =
      typeof tlsRaw === "object" && tlsRaw !== null
        ? 1
        : number(
            tlsRaw ??
              (["trojan", "hysteria2", "tuic", "anytls", "naive"].includes(type)
                ? 1
                : 0),
            path + ".tls",
            0,
            2,
          );
  const tls =
    typeof tlsRaw === "object" && tlsRaw !== null
      ? new Fields(tlsRaw, path + ".tls")
      : p.nested("tls_settings");
  const reality = p.nested("reality_settings"),
    utls = p.nested("utls"),
    network = p.nested("network_settings");
  const kind = text(p.take("network") ?? "tcp", path + ".network", 20);
  const headers = network.nested("headers");
  const hostSources = [
    headers.take("Host"),
    headers.take("host"),
    network.take("host"),
  ].filter((value) => value != null && value !== "");
  if (new Set(hostSources).size > 1)
    fail(
      network.path,
      "Conflicting transport Host values must be resolved before import",
    );
  const rawHost = hostSources[0] ?? "";
  const host = kind === "h2" ? "" : rawHost;
  const hosts =
    kind === "h2"
      ? Array.isArray(rawHost)
        ? rawHost
        : rawHost
          ? [rawHost]
          : []
      : [];
  let transportPath = text(
    network.take("path") ?? "/",
    network.path + ".path",
    1024,
  );
  const earlyValues = [
    network.take("maxEarlyData"),
    network.take("max_early_data"),
  ]
    .filter((value) => value != null)
    .map((value) => number(value, network.path + ".maxEarlyData", 0, 4096));
  const earlyHeaders = [
    network.take("earlyDataHeaderName"),
    network.take("early_data_header_name"),
  ].filter((value) => value != null && value !== "");
  if (new Set(earlyHeaders).size > 1)
    fail(network.path, "Conflicting early-data headers");
  if (kind === "ws" && transportPath.includes("?")) {
    const splitAt = transportPath.indexOf("?"),
      pieces = transportPath.slice(splitAt + 1).split("&"),
      kept: string[] = [];
    for (const piece of pieces) {
      const entry = new URLSearchParams(piece);
      if (entry.has("ed")) {
        const raw = entry.get("ed")!;
        if (!/^[0-9]+$/.test(raw))
          fail(network.path + ".path", "Invalid WS ed value");
        earlyValues.push(number(raw, network.path + ".path.ed", 0, 4096));
      } else kept.push(piece);
    }
    transportPath =
      transportPath.slice(0, splitAt) +
      (kept.length ? "?" + kept.join("&") : "");
  }
  if (new Set(earlyValues).size > 1)
    fail(
      network.path,
      "Conflicting early-data limits; query and explicit fields must agree",
    );
  const maxEarlyData = earlyValues[0] ?? 0;
  const rawExtra = network.take("extra");
  const extra =
    rawExtra == null
      ? {}
      : record(
          json(rawExtra, network.path + ".extra"),
          network.path + ".extra",
        );
  const parsedExtra = xhttpExtraSettings.safeParse(extra);
  // --allow-unmapped may relax bookkeeping; it must never discard transport semantics.
  if (!parsedExtra.success || (kind !== "xhttp" && Object.keys(extra).length))
    fail(
      network.path + ".extra",
      "Unsupported or invalid XHTTP extra; review the explicit fields and limits before import",
    );
  if (Object.keys(headers.row).some((key) => !["Host", "host"].includes(key)))
    fail(
      headers.path,
      "Only a transport Host header can be preserved; custom headers require manual conversion",
    );
  const multiplex = p.nested("multiplex"),
    encryption = p.nested("encryption");
  const brutal = multiplex.nested("brutal");
  const mux = multiplexSettings.parse({
    enabled: bool(multiplex.take("enabled"), multiplex.path + ".enabled"),
    protocol: multiplex.take("protocol") ?? "yamux",
    max_connections: number(
      multiplex.take("max_connections") ?? 0,
      multiplex.path + ".max_connections",
      0,
      1024,
    ),
    min_streams: number(
      multiplex.take("min_streams") ?? 0,
      multiplex.path + ".min_streams",
      0,
      65535,
    ),
    max_streams: number(
      multiplex.take("max_streams") ?? 0,
      multiplex.path + ".max_streams",
      0,
      65535,
    ),
    padding: bool(multiplex.take("padding"), multiplex.path + ".padding"),
    brutal: {
      enabled: bool(brutal.take("enabled"), brutal.path + ".enabled"),
      up_mbps: number(
        brutal.take("up_mbps") ?? 0,
        brutal.path + ".up_mbps",
        0,
        100000,
      ),
      down_mbps: number(
        brutal.take("down_mbps") ?? 0,
        brutal.path + ".down_mbps",
        0,
        100000,
      ),
    },
  });
  for (const fields of [multiplex, brutal])
    for (const key of Object.keys(fields.row))
      if (!fields.seen.has(key))
        fail(
          fields.path + "." + key,
          "Unsupported multiplex field; cannot discard connection semantics",
        );
  if (mux.brutal.enabled)
    warn(
      "brutal_direction",
      multiplex.path,
      "Brutal rates are preserved as client upload/download; node inbound upload/download will be reversed to preserve asymmetric bandwidth.",
    );
  const encryptionEnabled = bool(
      encryption.take("enabled"),
      encryption.path + ".enabled",
    ),
    encryptValue = text(
      encryption.take("encryption") ?? "",
      encryption.path + ".encryption",
      VLESS_CONFIG_MAX_LENGTH,
    ),
    decryptValue = text(
      encryption.take("decryption") ?? "",
      encryption.path + ".decryption",
      VLESS_CONFIG_MAX_LENGTH,
    );
  if (!encryptionEnabled && (encryptValue || decryptValue))
    warn(
      "inactive_setting",
      encryption.path,
      "Inactive VLESS encryption is not imported.",
    );
  encryption.finish();
  const ech = tls.nested("ech");
  const echEnabled = bool(ech.take("enabled"), ech.path + ".enabled"),
    echConfig = text(ech.take("config") ?? "", ech.path + ".config", 16384),
    echKey = text(ech.take("key") ?? "", ech.path + ".key", 16384),
    echQuery = text(
      ech.take("query_server_name") ?? "",
      ech.path + ".query_server_name",
      253,
    );
  const echKeyPath = text(
    ech.take("key_path") ?? "",
    ech.path + ".key_path",
    4096,
  );
  if (ech.take("config_path"))
    fail(
      ech.path + ".config_path",
      "Export the public ECH config inline; a node filesystem path cannot be used by subscription clients",
    );
  if (!echEnabled && (echConfig || echKey || echQuery || echKeyPath))
    warn(
      "inactive_setting",
      ech.path,
      "Inactive ECH settings are not imported.",
    );
  ech.finish();
  const obfs = p.take("obfs");
  const hy = {
    obfs: { enabled: false, password: "" },
    up_mbps: 0,
    down_mbps: 0,
    ports: hoppingPorts,
    hop_interval: 30,
  };
  const hopInterval = p.take("hop_interval");
  // Alternate layouts must never be discarded by --allow-unmapped.
  for (const field of [
    "ports",
    "hopInterval",
    "minHopInterval",
    "maxHopInterval",
    "hop_interval_max",
  ])
    if (Object.hasOwn(p.row, field))
      fail(
        path + "." + field,
        "Use top-level public ports and protocol_settings.hop_interval (fixed seconds)",
      );
  if (type !== "hysteria2" && hopInterval != null)
    fail(
      path + ".hop_interval",
      "Port hopping is only supported for Hysteria 2",
    );
  const tuic = {
    congestion_control: "bbr",
    udp_relay_mode: "native",
    heartbeat: "10s",
    zero_rtt_handshake: false,
  };
  if (type === "hysteria2") {
    hy.hop_interval = number(
      hopInterval ?? 30,
      path + ".hop_interval",
      5,
      86400,
    );
    if (number(p.take("version") ?? 2, path + ".version") !== 2)
      fail(path + ".version", "Hysteria 1 cannot be imported as Hysteria 2");
    if (obfs != null) {
      const o = new Fields(json(obfs, path + ".obfs"), path + ".obfs");
      hy.obfs.enabled = bool(o.take("open"), o.path + ".open");
      const kind = o.take("type"),
        password = o.take("password");
      if (hy.obfs.enabled) {
        if (kind != null && kind !== "salamander")
          fail(o.path + ".type", "only Salamander obfuscation is supported");
        hy.obfs.password = text(password ?? "", o.path + ".password", 256);
      } else if (password)
        warn(
          "inactive_setting",
          o.path,
          "Disabled obfuscation password is not imported.",
        );
      o.finish();
    }
    const bandwidth = p.nested("bandwidth");
    hy.up_mbps = number(
      bandwidth.take("up") ?? 0,
      bandwidth.path + ".up",
      0,
      100000,
    );
    hy.down_mbps = number(
      bandwidth.take("down") ?? 0,
      bandwidth.path + ".down",
      0,
      100000,
    );
    bandwidth.finish();
  } else if (obfs != null && obfs !== "")
    fail(path + ".obfs", "obfuscation is only supported for Hysteria2");
  if (type === "tuic") {
    if (number(p.take("version") ?? 5, path + ".version") !== 5)
      fail(path + ".version", "only TUIC 5 is supported");
    // Upstream default is cubic; our new nodes default to bbr. Preserve source behavior.
    tuic.congestion_control = text(
      p.take("congestion_control") ?? "cubic",
      path + ".congestion_control",
      30,
    );
    tuic.udp_relay_mode = text(
      p.take("udp_relay_mode") ?? "native",
      path + ".udp_relay_mode",
      30,
    );
    tuic.heartbeat = text(p.take("heartbeat") ?? "10s", path + ".heartbeat", 6);
    tuic.zero_rtt_handshake = bool(
      p.take("zero_rtt_handshake"),
      path + ".zero_rtt_handshake",
    );
    if (p.take("auth_timeout") != null)
      fail(
        path + ".auth_timeout",
        "The managed node does not consume a configurable TUIC auth_timeout",
      );
  }
  const sip003 = parseSip003(p.take("plugin"), p.take("plugin_opts"));
  const real = tlsMode === 2;
  const tlsServer = tls.take("server_name"),
    legacyServer = p.take("server_name"),
    realServer = reality.take("server_name");
  const tlsInsecure = tls.take("allow_insecure"),
    legacyInsecure = p.take("allow_insecure"),
    realInsecure = reality.take("allow_insecure");
  const pub = reality.take("public_key"),
    priv = reality.take("private_key"),
    short = reality.take("short_id");
  const realityPort = reality.take("server_port");
  if (!real && [pub, priv, short].some((v) => v != null && v !== ""))
    warn(
      "inactive_setting",
      reality.path,
      "Reality credentials exist while TLS mode is not Reality; credentials are not imported.",
    );
  const tlsAlpn = tls.take("alpn"),
    alpn = p.take("alpn") ?? tlsAlpn ?? (type === "tuic" ? ["h3"] : []);
  const padding = type === "anytls" ? p.take("padding_scheme") : undefined;
  const mapped = {
    tls: {
      enabled: tlsMode !== 0,
      server_name: real
        ? (realServer ?? "")
        : (tlsServer ?? legacyServer ?? ""),
      insecure: bool(
        real ? realInsecure : (tlsInsecure ?? legacyInsecure),
        path + ".allow_insecure",
      ),
      alpn: list(alpn, path + ".alpn"),
      fingerprint: bool(utls.take("enabled"), utls.path + ".enabled")
        ? (utls.take("fingerprint") ?? "chrome")
        : "",
      reality_public_key: real ? (pub ?? "") : "",
      reality_short_id: real ? (short ?? "") : "",
      ech: {
        enabled: echEnabled,
        config: echEnabled ? echConfig : "",
        query_server_name: echEnabled ? echQuery : "",
      },
    },
    transport: {
      kind,
      path: transportPath,
      host,
      hosts,
      service_name:
        network.take("serviceName") ?? network.take("service_name") ?? "",
      max_early_data: maxEarlyData,
      early_data_header_name:
        earlyHeaders[0] ?? (maxEarlyData ? "Sec-WebSocket-Protocol" : ""),
      mode: network.take("mode") ?? "auto",
      extra: parsedExtra.data,
    },
    cipher: p.take("cipher") ?? "aes-128-gcm",
    flow: p.take("flow") ?? "",
    reality_private_key: real ? (priv ?? "") : "",
    reality_server_port: real
      ? number(realityPort ?? 443, reality.path + ".server_port", 1, 65535)
      : 443,
    ech_private_key: echEnabled ? echKey : "",
    ech_key_path: echEnabled ? echKeyPath : "",
    encryption: {
      enabled: encryptionEnabled,
      encryption: encryptionEnabled ? encryptValue : "",
      decryption: encryptionEnabled ? decryptValue : "",
    },
    ss2022: { server_key: "" },
    sip003,
    multiplex: mux,
    hysteria2: hy,
    tuic,
    anytls: {
      ...(type === "anytls"
        ? {
            idle_session_check_interval:
              p.take("idle_session_check_interval") ?? "30s",
            idle_session_timeout: p.take("idle_session_timeout") ?? "30s",
            min_idle_session: p.take("min_idle_session") ?? 0,
          }
        : {}),
      padding_scheme:
        typeof padding === "string"
          ? padding
              .split(/\r?\n/)
              .map((v) => v.trim())
              .filter(Boolean)
          : list(padding ?? [], path + ".padding_scheme"),
    },
  };
  const suppliedServerKey = row.take("server_key");
  if (
    type === "shadowsocks" &&
    typeof mapped.cipher === "string" &&
    mapped.cipher.startsWith("2022-")
  ) {
    if (
      !["2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm"].includes(
        mapped.cipher,
      )
    )
      fail(path + ".cipher", "SS2022 supports AES multi-user methods only");
    const length = mapped.cipher === "2022-blake3-aes-128-gcm" ? 16 : 32;
    if (suppliedServerKey != null && suppliedServerKey !== "")
      mapped.ss2022.server_key = text(
        suppliedServerKey,
        row.path + ".server_key",
        44,
      );
    else {
      if (createdAt === undefined)
        fail(
          row.path + ".created_at",
          "SS2022 needs an explicit server_key or exact source creation timestamp; never infer from export time",
        );
      mapped.ss2022.server_key = Buffer.from(
        createHash("md5")
          .update(String(createdAt))
          .digest("hex")
          .slice(0, length),
        "ascii",
      ).toString("base64");
    }
  } else if (suppliedServerKey != null && suppliedServerKey !== "")
    warn(
      "inactive_setting",
      row.path + ".server_key",
      "Non-SS2022 derived server key is not imported.",
    );
  if (real && (!mapped.tls.reality_public_key || !mapped.reality_private_key))
    fail(reality.path, "Reality requires exported public and private keys");
  tls.finish();
  reality.finish();
  utls.finish();
  headers.finish();
  network.finish();
  p.finish();
  // Reuse production validation so imported nodes cannot bypass protocol restrictions.
  if (
    !nodeResult.data.kernel_type &&
    (kind === "h2" ||
      (type === "shadowsocks" && mapped.cipher === "aes-192-gcm"))
  )
    nodeResult.data.kernel_type = "singbox";
  const parsed = serverInput.shape.protocol_settings.parse({
    ...mapped,
    node: nodeResult.data,
  });
  try {
    if (parsed.tls.ech.config)
      parsed.tls.ech.config = normalize_ech_config(parsed.tls.ech.config);
    if (parsed.ech_private_key)
      validate_ech_keypair(parsed.tls.ech.config, parsed.ech_private_key);
    if (parsed.encryption.enabled)
      validate_vless_keypair(
        parsed.encryption.encryption,
        parsed.encryption.decryption,
      );
  } catch {
    fail(
      path,
      "ECH or VLESS encryption has unsupported parameters, malformed data or mismatched keys",
    );
  }
  if (real) {
    try {
      const prefix = Buffer.from("302e020100300506032b656e04220420", "hex");
      const key = createPrivateKey({
        key: Buffer.concat([
          prefix,
          Buffer.from(parsed.reality_private_key, "base64url"),
        ]),
        format: "der",
        type: "pkcs8",
      });
      if (
        createPublicKey(key).export({ format: "jwk" }).x !==
        parsed.tls.reality_public_key
      )
        throw new Error("key_mismatch");
    } catch {
      fail(reality.path, "Reality private/public key pair does not match");
    }
  }
  return parsed;
}

async function main(): Promise<void> {
  const opt = options(Bun.argv.slice(2));
  initSync({
    module: await readFile(
      resolve(root, "packages/wasm/generated/xboard_wasm_bg.wasm"),
    ),
  });
  if ((await stat(opt.input)).size > 25 * 1024 * 1024)
    fail("input", "maximum export size is 25 MiB");
  const source = await readFile(opt.input, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    fail("input", "invalid JSON (SQL and executable exports are not accepted)");
  }
  const f = new Fields(value, "$"),
    sha = createHash("sha256").update(source).digest("hex");
  if (f.take("format") !== "xboard-export-v1")
    fail("$.format", "must equal xboard-export-v1");
  f.take("currency"); // Historical financial metadata is deliberately excluded.
  const exportedAt = timestamp(f.take("exported_at"), "$.exported_at");
  const sourceTimezone = text(
    f.take("source_timezone"),
    "$.source_timezone",
    100,
  );
  let utcSchedule = false;
  try {
    utcSchedule =
      new Intl.DateTimeFormat("en", {
        timeZone: sourceTimezone,
      }).resolvedOptions().timeZone === "UTC";
  } catch {
    fail(
      "$.source_timezone",
      "must be a valid IANA timezone matching the source application config",
    );
  }
  const units = new Fields(f.take("units"), "$.units");
  for (const [key, expected] of Object.entries({
    plan_transfer_enable: "GiB",
    user_traffic: "bytes",
    timestamps: "unix_seconds",
  }))
    if (units.take(key) !== expected)
      fail(units.path + "." + key, `must explicitly equal ${expected}`);
  // Accept old export envelopes, but never migrate commercial data or settings.
  units.take("money");
  units.take("plan_prices");
  const sourceUnits = {
    plan_transfer_enable: "GiB",
    user_traffic: "bytes",
    timestamps: "unix_seconds",
  };
  units.finish();
  const defaultReset = number(
    f.take("default_reset_traffic_method"),
    "$.default_reset_traffic_method",
    0,
    4,
  );
  const intervalResult = nodeIntervalSettings.safeParse({
    server_push_interval: f.take("server_push_interval"),
    server_pull_interval: f.take("server_pull_interval"),
  });
  if (!intervalResult.success)
    for (const issue of intervalResult.error.issues)
      issues.push({
        severity: "error",
        code: "invalid_node_interval",
        path: "$." + issue.path.join("."),
        message: issue.message,
      });
  // Invalid settings are reported with the other records; no SQL artifact is
  // emitted for a blocked import, even when --allow-unmapped is present.
  const sourceIntervals = intervalResult.success ? intervalResult.data : {};
  const sourceGroups = list(f.take("groups"), "$.groups"),
    sourcePlans = list(f.take("plans"), "$.plans"),
    sourceUsers = list(f.take("users"), "$.users"),
    sourceServers = list(f.take("servers"), "$.servers"),
    sourceRoutes = list(f.take("routes") ?? [], "$.routes");
  if (
    sourceGroups.length +
      sourcePlans.length +
      sourceUsers.length +
      sourceServers.length +
      sourceRoutes.length >
    LIMIT
  )
    fail("input", `maximum ${LIMIT} total records`);
  f.finish();
  const groups = new Map<number, Record<string, SqlValue>>(),
    plans = new Map<number, Record<string, SqlValue>>(),
    users = new Map<number, Record<string, SqlValue>>(),
    servers = new Map<number, Record<string, SqlValue>>(),
    routes = new Map<number, Record<string, SqlValue>>(),
    nodeTraffic = new Map<number, Record<string, SqlValue>>();
  const resetUsers: number[] = [];
  const excludedFields: Record<string, number> = {};
  function exclude(row: Fields, keys: string[]): void {
    for (const key of keys) {
      if (row.take(key) !== undefined)
        excludedFields[key] = (excludedFields[key] ?? 0) + 1;
    }
  }
  const unique = {
    emails: new Set<string>(),
    tokens: new Set<string>(),
    uuids: new Set<string>(),
    telegramIds: new Set<number>(),
    groupNames: new Set<string>(),
    serverCodes: new Set<string>(),
  };
  function attempt(fn: () => void, path: string): void {
    try {
      fn();
    } catch (error) {
      issues.push({
        severity: "error",
        code: "invalid_record",
        path,
        message: error instanceof Error ? error.message : "Invalid record",
      });
    }
  }
  function add(
    map: Map<number, Record<string, SqlValue>>,
    entry: Record<string, SqlValue>,
    path: string,
  ): void {
    const id = entry["id"] as number;
    if (map.has(id)) fail(path + ".id", "duplicate ID");
    map.set(id, entry);
  }
  function requireRef(
    map: Map<number, unknown>,
    id: number | null,
    path: string,
  ): void {
    if (id !== null && !map.has(id))
      fail(path, "referenced record is missing or invalid");
  }
  for (const [i, value] of sourceGroups.entries())
    attempt(() => {
      const r = new Fields(value, `$.groups[${i}]`),
        id = number(r.take("id"), r.path + ".id", 1, 2_147_483_647),
        parsedName = serverGroupName.safeParse(r.take("name"));
      if (!parsedName.success)
        fail(r.path + ".name", parsedName.error.issues[0]!.message);
      const name = parsedName.data;
      if (unique.groupNames.has(name))
        fail(r.path + ".name", "duplicate group name");
      unique.groupNames.add(name);
      add(
        groups,
        {
          id,
          name,
          created_at: timestamp(
            r.take("created_at") ?? exportedAt,
            r.path + ".created_at",
          ),
        },
        r.path,
      );
      r.finish();
    }, `$.groups[${i}]`);
  for (const [i, value] of sourcePlans.entries())
    attempt(() => {
      const r = new Fields(value, `$.plans[${i}]`),
        id = number(r.take("id"), r.path + ".id", 1, 2_147_483_647),
        group = number(
          r.take("group_id"),
          r.path + ".group_id",
          1,
          2_147_483_647,
        );
      requireRef(groups, group, r.path + ".group_id");
      exclude(r, [
        "prices",
        "month_price",
        "quarter_price",
        "half_year_price",
        "year_price",
        "two_year_price",
        "three_year_price",
        "onetime_price",
        "reset_price",
        "show",
        "sell",
      ]);
      const { reset_traffic_method, ...planFields } = planInput.parse({
        tags: list(r.take("tags") ?? [], r.path + ".tags"),
        id,
        group_id: group,
        name: r.take("name"),
        content: r.take("content") ?? "",
        transfer_enable: decimalScale(
          r.take("transfer_enable"),
          1_073_741_824,
          r.path + ".transfer_enable",
        ),
        speed_limit: number(
          r.take("speed_limit") ?? 0,
          r.path + ".speed_limit",
        ),
        device_limit: number(
          r.take("device_limit") ?? 0,
          r.path + ".device_limit",
        ),
        reset_traffic_method: resetMethod(
          r.take("reset_traffic_method"),
          r.path + ".reset_traffic_method",
        ),
        renew: bool(r.take("renew"), r.path + ".renew", true),
        capacity_limit: (() => {
          const value = r.take("capacity_limit");
          return value == null
            ? null
            : number(value, r.path + ".capacity_limit", 0, 2_147_483_647);
        })(),
        sort: number(r.take("sort") ?? 0, r.path + ".sort"),
      });
      add(
        plans,
        {
          ...planFields,
          tags: JSON.stringify(planFields.tags ?? []),
          reset_policy: reset_traffic_method,
          id,
          renew: +planFields.renew,
          created_at: timestamp(
            r.take("created_at") ?? exportedAt,
            r.path + ".created_at",
          ),
          updated_at: timestamp(
            r.take("updated_at") ?? exportedAt,
            r.path + ".updated_at",
          ),
        },
        r.path,
      );
      r.finish();
    }, `$.plans[${i}]`);
  for (const [i, value] of sourceUsers.entries())
    attempt(() => {
      const r = new Fields(value, `$.users[${i}]`),
        id = number(r.take("id"), r.path + ".id", 1, 2_147_483_647);
      const email = emailAddress.parse(r.take("email")),
        uuid = text(r.take("uuid"), r.path + ".uuid", 36),
        token = text(r.take("token"), r.path + ".token", 64);
      if (
        !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/.test(
          uuid,
        )
      )
        fail(
          r.path + ".uuid",
          "valid UUID required; never silently rotate node credentials",
        );
      if (!/^[0-9a-fA-F]{32,64}$/.test(token))
        fail(
          r.path + ".token",
          "requires 32–64 hexadecimal characters; never silently rotate subscription credentials",
        );
      for (const [set, identity] of [
        [unique.emails, email],
        [unique.tokens, token],
        [unique.uuids, uuid.toLowerCase()],
      ] as const) {
        if (set.has(identity)) fail(r.path, "duplicate email/token/UUID");
        set.add(identity);
      }
      const telegram = r.take("telegram_id");
      const telegramId =
        telegram == null
          ? null
          : number(telegram, r.path + ".telegram_id", 1, 2 ** 52 - 1);
      if (telegramId !== null) {
        if (unique.telegramIds.has(telegramId))
          fail(r.path + ".telegram_id", "duplicate Telegram account");
        unique.telegramIds.add(telegramId);
      }
      let password = text(r.take("password"), r.path + ".password", 512);
      const algorithm = r.take("password_algo"),
        salt = r.take("password_salt");
      if (
        !supportedHash(password) ||
        (algorithm != null &&
          algorithm !== "" &&
          !["bcrypt", "argon2id"].includes(String(algorithm))) ||
        (salt != null && salt !== "")
      ) {
        if (!opt.allowPasswordReset)
          fail(
            r.path + ".password",
            "unsupported password hash or resource parameters; --allow-password-reset explicitly disables this password and requires an administrator password reset",
          );
        password = disabledHash();
        resetUsers.push(id);
        warn(
          "password_reset_required",
          r.path + ".password",
          "Replaced with a random hash having no known password. An administrator must set a new password before the account can log in.",
        );
      }
      const plan = nullableId(r.take("plan_id"), r.path + ".plan_id"),
        group = nullableId(r.take("group_id"), r.path + ".group_id");
      requireRef(plans, plan, r.path + ".plan_id");
      requireRef(groups, group, r.path + ".group_id");
      exclude(r, [
        "invite_user_id",
        "balance",
        "commission_balance",
        "commission_rate",
        "commission_type",
        "discount",
        "payment_hold",
        "commission_debt",
        "service_value",
      ]);
      const expired = nullableTime(
          r.take("expired_at"),
          r.path + ".expired_at",
        ),
        nextReset = nullableTime(
          r.take("next_reset_at"),
          r.path + ".next_reset_at",
        ),
        lastReset = nullableTime(
          r.take("last_reset_at"),
          r.path + ".last_reset_at",
        );
      const declared =
        plan === null ? "never" : plans.get(plan)!["reset_policy"];
      const reset =
        declared === "inherit"
          ? resetMethod(defaultReset, "$.default_reset_traffic_method")
          : declared;
      if (reset === "never" && nextReset !== null)
        fail(
          r.path + ".next_reset_at",
          "a never-reset plan cannot have a scheduled reset; resolve source inconsistency first",
        );
      if (
        reset !== "never" &&
        nextReset === null &&
        expired !== null &&
        expired > exportedAt
      )
        warn(
          "missing_reset_schedule",
          r.path + ".next_reset_at",
          "Preserved NULL; automatic resets remain disabled until an operator sets a verified schedule.",
        );
      if (reset !== "never" && nextReset !== null && !utcSchedule)
        warn(
          "reset_timezone_changed",
          r.path + ".next_reset_at",
          "First reset instant is preserved. Later resets use UTC calendar boundaries or the expiry month/day anchor in UTC; the source timezone can differ around calendar boundaries/DST. Review this schedule conversion explicitly.",
        );
      const u = number(r.take("u") ?? 0, r.path + ".u"),
        d = number(r.take("d") ?? 0, r.path + ".d");
      if (!Number.isSafeInteger(u + d))
        fail(r.path, "u+d exceeds safe integer range");
      add(
        users,
        {
          id,
          email,
          uuid,
          token,
          telegram_id: telegramId,
          remarks: text(r.take("remarks") ?? "", r.path + ".remarks", 2000),
          password,
          plan_id: plan,
          group_id: group,
          transfer_enable: number(
            r.take("transfer_enable") ?? 0,
            r.path + ".transfer_enable",
          ),
          u,
          d,
          expired_at: expired,
          next_reset_at: nextReset,
          reset_day:
            nextReset === null
              ? null
              : new Date(
                  (expired ?? lastReset ?? nextReset) * 1000,
                ).getUTCDate(),
          reset_month:
            nextReset === null
              ? null
              : new Date(
                  (expired ?? lastReset ?? nextReset) * 1000,
                ).getUTCMonth() + 1,
          reset_policy: reset as string,
          speed_limit: number(
            r.take("speed_limit") ?? 0,
            r.path + ".speed_limit",
            0,
            100_000,
          ),
          device_limit: number(
            r.take("device_limit") ?? 0,
            r.path + ".device_limit",
            0,
            10_000,
          ),
          banned: +bool(r.take("banned"), r.path + ".banned"),
          is_admin: +bool(r.take("is_admin"), r.path + ".is_admin"),
          created_at: timestamp(
            r.take("created_at") ?? exportedAt,
            r.path + ".created_at",
          ),
          updated_at: timestamp(
            r.take("updated_at") ?? exportedAt,
            r.path + ".updated_at",
          ),
          service_started_at: null,
          service_generation: 0,
        },
        r.path,
      );
      r.finish();
    }, `$.users[${i}]`);
  for (const [i, value] of sourceRoutes.entries())
    attempt(() => {
      const r = new Fields(value, `$.routes[${i}]`),
        id = number(r.take("id"), r.path + ".id", 1, 2147483647),
        action = r.take("action"),
        actionValue = r.take("action_value");
      const validated = nodeRouteInput.parse({
        request_id: crypto.randomUUID(),
        remarks: r.take("remarks") ?? `Route ${id}`,
        match: list(r.take("match"), r.path + ".match"),
        action,
        action_value:
          actionValue === "" || actionValue === undefined ? null : actionValue,
      });
      add(
        routes,
        {
          id,
          remarks: validated.remarks,
          match: JSON.stringify(validated.match),
          action: validated.action,
          action_value: validated.action_value,
          created_at: timestamp(
            r.take("created_at") ?? exportedAt,
            r.path + ".created_at",
          ),
          updated_at: timestamp(
            r.take("updated_at") ?? exportedAt,
            r.path + ".updated_at",
          ),
        },
        r.path,
      );
      r.finish();
    }, `$.routes[${i}]`);
  for (const [i, value] of sourceServers.entries())
    attempt(() => {
      const r = new Fields(value, `$.servers[${i}]`),
        id = number(r.take("id"), r.path + ".id", 1, 2_147_483_647);
      const originalType = text(r.take("type"), r.path + ".type", 30),
        type =
          originalType === "hysteria"
            ? "hysteria2"
            : originalType === "v2ray"
              ? "vmess"
              : originalType;
      const groupsForNode = list(
        r.take("group_ids"),
        r.path + ".group_ids",
      ).map((v) => number(v, r.path + ".group_ids", 1, 2_147_483_647));
      for (const group of groupsForNode)
        requireRef(groups, group, r.path + ".group_ids");
      const parent = nullableId(r.take("parent_id"), r.path + ".parent_id"),
        routeIds = list(r.take("route_ids") ?? [], r.path + ".route_ids").map(
          (v) => number(v, r.path + ".route_ids", 1, 2147483647),
        );
      for (const route of routeIds)
        requireRef(routes, route, r.path + ".route_ids");
      const rateEnabled = bool(
          r.take("rate_time_enable"),
          r.path + ".rate_time_enable",
        ),
        sourceRanges = list(
          r.take("rate_time_ranges") ?? [],
          r.path + ".rate_time_ranges",
        );
      if (sourceRanges.length && !utcSchedule)
        fail(
          r.path + ".rate_time_ranges",
          "Convert source rate windows to UTC explicitly before import; recurring local time cannot be copied as UTC",
        );
      if (sourceRanges.length > 24)
        fail(r.path + ".rate_time_ranges", "maximum 24 source rate windows");
      // Upstream matches the first range and includes its ending minute. Expand
      // bounded minute slots, then compress to our half-open UTC representation.
      const minutes: (number | null)[] = Array(1440).fill(null);
      for (const [index, raw] of sourceRanges.entries()) {
        const window = new Fields(raw, r.path + `.rate_time_ranges[${index}]`),
          start = text(window.take("start"), window.path + ".start", 5),
          end = text(window.take("end"), window.path + ".end", 5),
          rate = decimalScale(
            window.take("rate"),
            10000,
            window.path + ".rate",
          );
        if (
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start) ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(end) ||
          start > end ||
          rate > 1000000
        )
          fail(
            window.path,
            "Expected an ordered same-day H:i range and rate between 0 and 100",
          );
        const toMinute = (v: string) =>
          Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
        for (let minute = toMinute(start); minute <= toMinute(end); minute++)
          if (minutes[minute] === null) minutes[minute] = rate;
        window.finish();
      }
      const windows: { start: string; end: string; rate_bps: number }[] = [];
      const clock = (m: number) =>
        `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      for (let minute = 0; minute < 1440;) {
        const rate = minutes[minute],
          start = minute++;
        while (minute < 1440 && minutes[minute] === rate) minute++;
        if (rate !== null && rate !== undefined)
          windows.push({
            start: clock(start),
            end: clock(minute),
            rate_bps: rate,
          });
      }
      const normalizedRanges = rateTimeRanges.parse(windows);
      const createdRaw = r.take("created_at");
      const createdAt =
        createdRaw == null
          ? undefined
          : timestamp(createdRaw, r.path + ".created_at");
      const sourcePort = r.take("port"),
        sourcePorts = r.take("ports");
      const dynamicPort =
        typeof sourcePort === "string" && /[-,]/.test(sourcePort);
      if (
        type !== "hysteria2" &&
        (dynamicPort || (sourcePorts != null && sourcePorts !== ""))
      )
        fail(
          r.path + ".ports",
          "Public port hopping is only supported for Hysteria 2",
        );
      const fromPort = dynamicPort
        ? normalizeHysteriaPorts(sourcePort as string)
        : "";
      const fromPorts =
        sourcePorts == null || sourcePorts === ""
          ? ""
          : normalizeHysteriaPorts(text(sourcePorts, r.path + ".ports", 383));
      if (dynamicPort && sourcePorts != null && fromPort !== fromPorts)
        fail(
          r.path + ".ports",
          "Conflicting public hopping ports and port range",
        );
      const hoppingPorts = fromPort || fromPorts;
      const port = dynamicPort
          ? Number(hoppingPorts.split(/[,-]/)[0])
          : number(sourcePort, r.path + ".port", 1, 65535),
        settings = serverSettings(r, type, createdAt, hoppingPorts);
      const parsed = serverInput.parse({
        code: r.take("code"),
        type,
        name: r.take("name"),
        host: r.take("host"),
        port,
        server_port: number(
          r.take("server_port") ?? port,
          r.path + ".server_port",
          1,
          65535,
        ),
        group_ids: groupsForNode,
        parent_id: parent,
        route_ids: routeIds,
        rate_time_enable: rateEnabled,
        rate_time_ranges: normalizedRanges,
        tags: list(r.take("tags") ?? [], r.path + ".tags"),
        protocol_settings: settings,
        rate_bps: decimalScale(r.take("rate") ?? 1, 10_000, r.path + ".rate"),
        transfer_enable: number(
          r.take("transfer_enable") ?? 0,
          r.path + ".transfer_enable",
        ),
        show: bool(r.take("show"), r.path + ".show", true),
        enabled: bool(r.take("enabled"), r.path + ".enabled", true),
        sort: number(r.take("sort") ?? 0, r.path + ".sort"),
      });
      const code = parsed.code || null;
      if (code !== null) {
        const key = JSON.stringify([parsed.type, code]);
        if (unique.serverCodes.has(key))
          fail(r.path + ".code", "duplicate code for this protocol");
        unique.serverCodes.add(key);
      }
      add(
        servers,
        {
          code,
          name: parsed.name,
          type: parsed.type,
          host: parsed.host,
          port: parsed.port,
          server_port: parsed.server_port,
          rate_bps: parsed.rate_bps,
          transfer_enable: parsed.transfer_enable ?? 0,
          sort: parsed.sort,
          id,
          // Machine credentials are created locally; legacy bindings are not imported.
          machine_id: null,
          parent_id: parent,
          route_ids: JSON.stringify(routeIds),
          rate_time_enable: +rateEnabled,
          rate_time_ranges: JSON.stringify(normalizedRanges),
          group_ids: JSON.stringify(
            [...parsed.group_ids].sort((a, b) => a - b),
          ),
          tags: JSON.stringify(parsed.tags),
          protocol_settings: JSON.stringify(parsed.protocol_settings),
          show: +parsed.show,
          enabled: +parsed.enabled,
          created_at: createdAt ?? exportedAt,
          updated_at: timestamp(
            r.take("updated_at") ?? exportedAt,
            r.path + ".updated_at",
          ),
        },
        r.path,
      );
      const rawU = number(r.take("u") ?? 0, r.path + ".u"),
        rawD = number(r.take("d") ?? 0, r.path + ".d");
      if (parent !== null && (rawU || rawD))
        fail(
          r.path,
          "Alias traffic must be reconciled with its parent before import",
        );
      if (parent === null && (rawU || rawD))
        nodeTraffic.set(id, { node_id: id, u: rawU, d: rawD });
      r.finish();
    }, `$.servers[${i}]`);
  const childCounts = new Map<number, number>();
  for (const [nodeId, node] of servers)
    if (node["parent_id"] !== null)
      attempt(() => {
        const parentId = node["parent_id"] as number,
          parent = servers.get(parentId);
        if (!parent || parentId === nodeId || parent["parent_id"] !== null)
          fail(
            `$.servers[id=${nodeId}].parent_id`,
            "Only a single level of aliases with an existing independent parent is supported",
          );
        childCounts.set(parentId, (childCounts.get(parentId) ?? 0) + 1);
        if (childCounts.get(parentId)! > 100)
          fail(
            `$.servers[id=${nodeId}].parent_id`,
            "A parent supports at most 100 aliases",
          );
        for (const key of [
          "type",
          "server_port",
          "group_ids",
          "protocol_settings",
          "route_ids",
          "rate_bps",
          "transfer_enable",
          "rate_time_enable",
          "rate_time_ranges",
        ])
          if (node[key] !== parent[key])
            fail(
              `$.servers[id=${nodeId}].${key}`,
              "Alias must match its parent's protocol, authorization, route and billing configuration; review the export instead of silently overwriting it",
            );
      }, `$.servers[id=${nodeId}]`);
  const sql: string[] = [],
    names = new Set<string>();
  const schema = await readFile(schemaPath, "utf8");
  for (const match of schema.matchAll(/CREATE TABLE\s+(\w+)\s*\(/g))
    names.add(match[1]!);
  names.delete("v2_settings");
  names.delete("telegram_config");
  names.delete("revisions");
  names.delete("job_state");
  names.delete("job_runs");
  const empty = [...names]
    .map((name) => `NOT EXISTS(SELECT 1 FROM ${name})`)
    .join(" AND ");
  sql.push(
    "-- Sensitive credentials: mode 0600. Apply only as ONE atomic D1 batch, never statement-by-statement.",
    "CREATE TABLE __xboard_import_guard(value INTEGER NOT NULL CHECK(value=1)) STRICT;",
    `INSERT INTO __xboard_import_guard SELECT CASE WHEN ${empty} THEN 1 ELSE 0 END;`,
    `UPDATE v2_settings SET value=${quoteSql(JSON.stringify(RESET_METHODS[defaultReset]))},updated_at=unixepoch() WHERE key='reset_traffic_method';`,
  );
  for (const [key, value] of Object.entries(sourceIntervals))
    sql.push(
      `INSERT INTO v2_settings(key,value) VALUES(${quoteSql(key)},${quoteSql(JSON.stringify(value))}) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=unixepoch();`,
    );
  for (const row of groups.values()) sql.push(insert("v2_server_group", row));
  for (const row of plans.values()) sql.push(insert("v2_plan", row));
  for (const row of users.values()) sql.push(insert("v2_user", row));
  for (const row of routes.values()) sql.push(insert("v2_server_route", row));
  for (const row of [...servers.values()].sort(
    (a, b) => Number(a["parent_id"] !== null) - Number(b["parent_id"] !== null),
  ))
    sql.push(insert("v2_server", row));
  for (const row of nodeTraffic.values()) sql.push(insert("node_traffic", row));
  sql.push(
    insert("audit_log", {
      actor_id: null,
      action: "migration.xboard_import",
      target: sha,
      detail: JSON.stringify({
        groups: groups.size,
        plans: plans.size,
        users: users.size,
        servers: servers.size,
        routes: routes.size,
        excluded_fields: excludedFields,
        source_units: sourceUnits,
      }),
      created_at: Math.floor(Date.now() / 1000),
    }),
    "DROP TABLE __xboard_import_guard;",
  );
  if (sql.length > 100_000)
    issues.push({
      severity: "error",
      code: "batch_limit",
      path: "$",
      message:
        "More than 100,000 SQL statements. Split/reconcile the source with an operator before importing.",
    });
  const out = opt.output ?? (await mkdtemp(join(tmpdir(), "xboard-import-")));
  if (opt.output) await mkdir(out, { mode: 0o700 }); // Never reuse/overwrite an existing artifact directory.
  const errors = issues.filter((v) => v.severity === "error"),
    report = {
      format: "xboard-import-report-v1",
      source_sha256: sha,
      source_reference:
        "cedar2025/Xboard@d826a3b32f73bde24acce2a3ab033c6538ce121d",
      source_exported_at: exportedAt,
      source_timezone: sourceTimezone,
      source_units: sourceUnits,
      node_intervals: sourceIntervals,
      counts: {
        groups: groups.size,
        plans: plans.size,
        users: users.size,
        servers: servers.size,
        routes: routes.size,
        excluded_fields: excludedFields,
      },
      password_reset_user_ids: resetUsers,
      issues,
      apply_status: errors.length
        ? "blocked"
        : opt.apply
          ? "pending"
          : "dry_run",
      omitted_history: [
        "orders",
        "payments",
        "refunds",
        "wallet balances and history",
        "plan prices and purchase configuration",
        "inviters and commissions",
        "traffic history",
        "sessions",
        "invitation codes",
        "notices/tickets",
        "site settings except traffic reset and node intervals; provider/node secrets",
      ],
      entitlement_policy:
        "Current quota, usage, reset schedules, group permissions and expiry are preserved. Financial and invitation data are not imported.",
    };
  async function artifact(file: string, content: string): Promise<void> {
    const handle = await open(join(out, file), "wx", 0o600);
    try {
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
  }
  await artifact("report.json", JSON.stringify(report, null, 2) + "\n");
  console.log(`Import report: ${join(out, "report.json")}`);
  if (errors.length)
    throw new Error(
      `Import blocked by ${errors.length} validation errors; no SQL was generated. Review report.json.`,
    );
  await artifact("import.sql", sql.join("\n") + "\n");
  console.log(`Protected SQL artifact: ${join(out, "import.sql")}`);
  if (!opt.apply) {
    console.log(
      `Dry-run completed; no database was opened. ${issues.length} report items require review.`,
    );
    return;
  }
  if (
    issues.some((issue) => issue.code !== "password_reset_required") &&
    !opt.allowUnmapped
  )
    throw new Error(
      "Report contains warnings. Review every item, then use --allow-unmapped to acknowledge accepted changes; database was not opened.",
    );
  const command = [
    "bun",
    "x",
    "wrangler",
    "d1",
    "execute",
    "DB",
    "--local",
    "--config",
    apiConfig,
    "--file",
    join(out, "import.sql"),
    "--json",
  ];
  if (opt.persistTo) command.push("--persist-to", opt.persistTo);
  const child = Bun.spawn(command, {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  // Wrangler's local D1 implementation executes the whole file through D1.batch: guard+all writes roll back together.
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  void stdout; // Never echo SQL/credentials in case a failed statement includes them.
  if (code !== 0) {
    await artifact(
      "apply-result.json",
      JSON.stringify({
        status: "failed",
        message:
          "Local atomic batch failed. Target may be nonempty or migrations incomplete; no partial import is committed.",
      }) + "\n",
    );
    void stderr;
    throw new Error(
      "Local D1 import failed and its batch rolled back. Ensure migrations are current and every business table is empty. Provider/SQL output was suppressed to protect credentials.",
    );
  }
  await artifact(
    "apply-result.json",
    JSON.stringify({
      status: "applied_local",
      source_sha256: sha,
      counts: report.counts,
      source_units: sourceUnits,
    }) + "\n",
  );
  console.log(
    "Imported into the empty local D1 database atomically. Original order/payment/traffic history remains in the source database; retain its protected backup.",
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Import failed");
  process.exitCode = 1;
});
