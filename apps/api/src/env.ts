import type { UserRow, ServerRow } from "@xboard/database";
export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  CACHE: KVNamespace;
  ENVIRONMENT: "development" | "production";
  APP_URL: string;
  API_URL: string;
  SUBSCRIBE_PATH?: string;
  ALLOWED_ORIGINS: string;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  NODE_TOKEN?: string;
  MAIL_FROM?: string;
  RESEND_API_KEY?: string;
  EMAIL_VERIFY_REQUIRED?: string;
}
export type MachineIdentity = { id: number; token_hash: string };
export type NodeContext = ServerRow & { machine_auth?: MachineIdentity };
export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: UserRow;
    node: NodeContext;
    machine: MachineIdentity;
    sessionHash: string;
    requestId: string;
  };
};
