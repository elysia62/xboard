export type SqlValue = string | number | null;

export class Database {
  constructor(readonly binding: D1Database) {}
  statement(sql: string, values: SqlValue[] = []): D1PreparedStatement {
    for (const v of values)
      if (typeof v === "number" && !Number.isSafeInteger(v))
        throw new Error("Unsafe SQL integer");
    return this.binding.prepare(sql).bind(...values);
  }
  first<T>(sql: string, values: SqlValue[] = []): Promise<T | null> {
    return this.statement(sql, values).first<T>();
  }
  async all<T>(sql: string, values: SqlValue[] = []): Promise<T[]> {
    return (await this.statement(sql, values).all<T>()).results;
  }
  run(sql: string, values: SqlValue[] = []): Promise<D1Result> {
    return this.statement(sql, values).run();
  }
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    return this.binding.batch(statements);
  }
}

export type ResetPolicy =
  "monthly" | "never" | "first_day_month" | "first_day_year" | "yearly";
export interface UserRow {
  telegram_id: number | null;
  id: number;
  email: string;
  password: string;
  uuid: string;
  token: string;
  plan_id: number | null;
  group_id: number | null;
  transfer_enable: number;
  u: number;
  d: number;
  expired_at: number | null;
  next_reset_at: number | null;
  reset_day: number | null;
  reset_month: number | null;
  reset_policy: ResetPolicy;
  reset_traffic_method: "monthly" | "never";
  speed_limit: number;
  device_limit: number;
  banned: number;
  is_admin: number;
  config_version: number;
  traffic_epoch: number;
  service_started_at: number | null;
  service_generation: number;
  created_at: number;
}
export interface PlanRow {
  tags: string;
  id: number;
  name: string;
  content: string;
  group_id: number;
  transfer_enable: number;
  speed_limit: number;
  device_limit: number;
  reset_traffic_method: "monthly" | "never";
  reset_policy: ResetPolicy | "inherit";
  renew: number;
  capacity_limit: number | null;
  sort: number;
}
export interface ServerRow {
  id: number;
  code: string | null;
  subscription_id: string;
  revision: number;
  deleted_at: number | null;
  parent_id: number | null;
  route_ids: string;
  rate_time_enable: number;
  rate_time_ranges: string;
  machine_id: number | null;
  name: string;
  type: string;
  host: string;
  port: number;
  server_port: number;
  group_ids: string;
  tags: string;
  protocol_settings: string;
  rate_bps: number;
  transfer_enable: number;
  show: number;
  enabled: number;
  sort: number;
  token_hash: string | null;
  updated_at: number;
}
