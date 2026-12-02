import type { UserRow, ServerRow } from "@xboard/database";
import type { ResolvedSiteSettings } from "@xboard/contracts";
export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  CACHE: KVNamespace;
  ENVIRONMENT?: "development" | "production";
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  NODE_TOKEN?: string;
}
export type MachineIdentity = { id: number; token_hash: string };
export type NodeContext = ServerRow & { machine_auth?: MachineIdentity };
export type AppEnv = {
  Bindings: Env;
  Variables: {
    site: ResolvedSiteSettings;
    user: UserRow;
    node: NodeContext;
    machine: MachineIdentity;
    sessionHash: string;
    requestId: string;
  };
};
