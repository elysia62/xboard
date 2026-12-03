// Server::PROTOCOL_CONFIGURATIONS, Xboard d826a3b, TYPE_ANYTLS.
export const upstreamAnyTlsPadding = [
  "stop=8",
  "0=30-30",
  "1=100-400",
  "2=400-500,c,500-1000,c,500-1000,c,500-1000,c,500-1000",
  "3=9-9,500-1000",
  "4=500-1000",
  "5=500-1000",
  "6=500-1000",
  "7=500-1000",
];

import { required } from "./test-types.ts";
export { required } from "./test-types.ts";
import type {
  SubscriptionNode,
  SubscriptionOutput,
} from "../packages/contracts/src/index.ts";
import type { AdminNode } from "../packages/api-client/src/index.ts";
export type { AdminNode, SubscriptionOutput };

/** Raw fixtures deliberately exercise missing fields and invalid enum values. */
export type FixtureFields<T> = T extends readonly (infer Item)[]
  ? FixtureFields<Item>[]
  : T extends object
    ? { [Key in keyof T]?: FixtureFields<T[Key]> | undefined }
    : T extends string
      ? string
      : T extends boolean
        ? boolean
        : T;
type XhttpExtra = import("../packages/contracts/src/xhttp.ts").XhttpExtra;
export type RawXhttpExtra = Omit<
  FixtureFields<XhttpExtra>,
  "scMinPostsIntervalMs" | "xmux"
> & {
  scMinPostsIntervalMs?: number | string | undefined;
  xmux?:
    | (Omit<FixtureFields<XhttpExtra["xmux"]>, "maxConnections"> & {
        maxConnections?: number | string | undefined;
      })
    | undefined;
};
export type ProtocolFixture = Omit<
  FixtureFields<SubscriptionNode>,
  "protocol" | "transport"
> & {
  transport?: Omit<FixtureFields<SubscriptionNode["transport"]>, "extra"> & {
    extra?: RawXhttpExtra;
  };
  id: number;
  name: string;
  protocol: string;
  host: string;
  port: number;
};
export type RawSettings = Record<string, unknown>;
export type GeneratedKeys = {
  config: string;
  key: string;
  encryption: string;
  decryption: string;
  public_key: string;
  private_key: string;
  short_id: string;
  server_key: string;
};
export type UserCredential = {
  token: string;
  uuid: string;
  id: number;
  transfer_enable: number;
  config_version: number;
};
export type NodeUser = {
  id: number;
  uuid: string;
  speed_limit: number;
  device_limit: number;
};
export interface ClientTls {
  enabled?: boolean;
  server_name?: string;
  insecure?: boolean;
  certificate?: string[];
  certificate_path?: string;
  key?: string[];
  key_path?: string;
  alpn?: string[];
  utls?: { enabled: boolean; fingerprint: string };
  ech?: {
    enabled?: boolean;
    config?: string[];
    key?: string[];
    query_server_name?: string;
  };
  reality?: {
    enabled?: boolean;
    public_key?: string;
    short_id?: string;
    private_key?: string;
    handshake?: { server: string; server_port: number };
  };
}
export interface ClientTransport {
  type?: string;
  path?: string;
  host?: string | string[];
  headers?: Record<string, string>;
  service_name?: string;
  max_early_data?: number;
  early_data_header_name?: string;
  [field: string]: unknown;
}
export interface ClientProxy {
  type: string;
  name?: string;
  tag?: string;
  server?: string;
  server_port?: number;
  port?: number;
  username?: string;
  password?: string;
  uuid?: string;
  cipher?: string;
  method?: string;
  tls?: ClientTls;
  transport?: ClientTransport;
  multiplex?: Record<string, unknown>;
  "ws-opts"?: {
    path?: string;
    headers?: Record<string, string>;
    [field: string]: unknown;
  };
  "xhttp-opts"?: {
    headers?: Record<string, string>;
    "reuse-settings"?: Record<string, unknown>;
    "download-settings"?: Record<string, unknown>;
    [field: string]: unknown;
  };
  "ech-opts"?: { enable?: boolean; config?: string; [field: string]: unknown };
  "reality-opts"?: Record<string, unknown>;
  smux?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  streamSettings?: Record<string, unknown>;
  outbounds?: string[];
  [field: string]: unknown;
}
export interface ClientDocument {
  proxies?: ClientProxy[];
  outbounds?: ClientProxy[];
  inbounds?: {
    type?: string;
    tag?: string;
    listen?: string;
    listen_port?: number;
    [field: string]: unknown;
  }[];
  log?: { level?: string; disabled?: boolean; [field: string]: unknown };
  dns?: {
    "nameserver-policy"?: Record<string, unknown>;
    servers?: {
      type?: string;
      tag?: string;
      server?: string;
      server_port?: number;
      [field: string]: unknown;
    }[];
    [field: string]: unknown;
  };
  route?: Record<string, unknown>;
  "proxy-groups"?: {
    name: string;
    type: string;
    proxies: string[];
    [field: string]: unknown;
  }[];
  [field: string]: unknown;
}
export interface NodeConfiguration {
  protocol: string;
  server_port: number;
  tls: number;
  tls_settings: {
    server_name: string;
    alpn?: string[];
    ech?: { key?: string; config?: string; key_path?: string };
    [field: string]: unknown;
  };
  network: string;
  networkSettings: Record<string, unknown>;
  base_config: { push_interval: number; pull_interval: number };
  cert_config?: Record<string, unknown>;
  multiplex?: { brutal?: Record<string, unknown>; [field: string]: unknown };
  [field: string]: unknown;
}
export function findNode(
  nodes: AdminNode[],
  predicate: (node: AdminNode) => boolean,
): AdminNode {
  return required(nodes.find(predicate), "Expected node was not returned");
}
export interface ClashDocument extends ClientDocument {
  proxies: ClientProxy[];
  "proxy-groups": {
    name: string;
    type: string;
    proxies: string[];
    [field: string]: unknown;
  }[];
}
export interface SingDocument extends ClientDocument {
  outbounds: ClientProxy[];
}
export type ErrorDocument = {
  error: { message: string; code: string; request_id: string };
};
export interface NativeListener {
  type: string;
  listen: string;
  listen_port?: number;
  port?: number;
  users?: {
    name?: string;
    uuid?: string;
    username?: string;
    password?: string;
  }[];
  tls?: ClientTls;
  transport?: ClientTransport;
  method?: string;
  password?: string;
  [field: string]: unknown;
}
export type FixtureProcess = import("node:child_process").ChildProcess & {
  fixtureLog(): string;
};
export type FixtureSocket =
  import("node:net").Socket | import("node:dgram").Socket;
export type WireCase = Omit<ProtocolFixture, "id" | "host" | "port"> & {
  padding?: string[];
};
export type ProxyStatus = { now: string; all?: string[] };
/** JSON is an external boundary; assertions in each test verify the selected
 * endpoint/client format after this single, explicit type assertion. */
export async function readJson<T>(response: {
  json(): Promise<unknown>;
}): Promise<T> {
  return (await response.json()) as T;
}

export interface Sip008Document {
  version: number;
  bytes_used: number;
  bytes_remaining: number;
  servers: {
    id: string;
    remarks: string;
    server: string;
    server_port: number;
    password: string;
    method: string;
    plugin?: string;
    plugin_opts?: string;
  }[];
}
export interface TemplateFixture {
  rules?: string[];
  proxies?: Record<string, unknown>[];
  "proxy-groups"?: {
    name: string;
    type: string;
    proxies: string[];
    [field: string]: unknown;
  }[];
  "rule-providers"?: Record<string, Record<string, unknown>>;
  outbounds?: ClientProxy[];
  inbounds?: { tag?: string; type?: string; [field: string]: unknown }[];
  route?: {
    rules?: Record<string, unknown>[];
    default_domain_resolver?: string;
    auto_detect_interface?: boolean;
    [field: string]: unknown;
  };
  dns?: {
    servers?: {
      tls?: { enabled?: boolean; server_name?: string; insecure?: boolean };
      [field: string]: unknown;
    }[];
    rules?: Record<string, unknown>[];
    [field: string]: unknown;
  };
  [field: string]: unknown;
}
