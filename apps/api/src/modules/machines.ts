import { Hono } from "hono";
import { z } from "zod";
import { id, safeInt } from "@xboard/contracts";
import type { SqlValue } from "@xboard/database";
import type { AppEnv, Env, MachineIdentity, NodeContext } from "../env";
import { nodeIntervals } from "../lib/node-intervals";
import { machineInstallCommand } from "../lib/machine-install";
import {
  ApiError,
  audit,
  body,
  constantEqual,
  db,
  digest,
  now,
  page,
  randomToken,
} from "../lib";

export interface MachineRow extends MachineIdentity {
  name: string;
  notes: string | null;
  is_active: number;
  last_seen_at: number | null;
  load_status: string | null;
  last_load_at: number;
  created_at: number;
  updated_at: number;
}
const identity = (value: unknown): number => {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !/^[1-9]\d*$/.test(String(value))
  )
    throw new ApiError(403, "机器鉴权失败", "machine_auth_failed");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > 2147483647)
    throw new ApiError(403, "机器鉴权失败", "machine_auth_failed");
  return parsed;
};
export async function authenticateMachine(
  env: Env,
  rawId: unknown,
  token: string,
): Promise<MachineRow> {
  const row = await db(env).first<MachineRow>(
    "SELECT * FROM v2_server_machine WHERE id=? AND is_active=1",
    [identity(rawId)],
  );
  if (!row || !constantEqual(row.token_hash, await digest(token)))
    throw new ApiError(403, "机器鉴权失败", "machine_auth_failed");
  return row;
}
/** The same predicate gates every statement in a report's D1 transaction. */
export function machineGuard(
  machine: MachineIdentity,
  nodeId?: number,
): { sql: string; values: SqlValue[] } {
  return nodeId === undefined
    ? {
        sql: "EXISTS(SELECT 1 FROM v2_server_machine WHERE id=? AND token_hash=? AND is_active=1)",
        values: [machine.id, machine.token_hash],
      }
    : {
        sql: "EXISTS(SELECT 1 FROM v2_server_machine m JOIN v2_server s ON s.machine_id=m.id WHERE m.id=? AND m.token_hash=? AND m.is_active=1 AND s.id=? AND s.enabled=1 AND s.deleted_at IS NULL AND s.parent_id IS NULL)",
        values: [machine.id, machine.token_hash, nodeId],
      };
}
export async function assertMachine(
  env: Env,
  machine: MachineIdentity,
  nodeId?: number,
): Promise<void> {
  const gate = machineGuard(machine, nodeId);
  const result = await db(env).first<{ authorized: number }>(
    `SELECT ${gate.sql} AS authorized`,
    gate.values,
  );
  if (result?.authorized !== 1)
    throw new ApiError(403, "机器凭据或节点绑定已失效", "machine_auth_failed");
}
export async function authenticateMachineNode(
  env: Env,
  machine: MachineIdentity,
  rawId: unknown,
): Promise<NodeContext & { last_seen_at: number | null }> {
  const node = await db(env).first<
    NodeContext & { last_seen_at: number | null }
  >(
    "SELECT s.*,n.last_seen_at FROM v2_server s LEFT JOIN node_status n ON n.node_id=s.id WHERE s.id=? AND s.machine_id=? AND s.enabled=1 AND s.deleted_at IS NULL AND s.parent_id IS NULL",
    [identity(rawId), machine.id],
  );
  if (!node)
    throw new ApiError(403, "节点不属于该机器或已停用", "machine_auth_failed");
  return {
    ...node,
    machine_auth: { id: machine.id, token_hash: machine.token_hash },
  };
}
export async function touchMachine(
  env: Env,
  machine: MachineRow,
): Promise<void> {
  const time = now();
  if ((machine.last_seen_at ?? 0) > time - 60) return;
  await db(env).run(
    "UPDATE v2_server_machine SET last_seen_at=? WHERE id=? AND token_hash=? AND is_active=1 AND (last_seen_at IS NULL OR last_seen_at<=?)",
    [time, machine.id, machine.token_hash, time - 60],
  );
}
export async function machineNodeList(env: Env, machine: MachineIdentity) {
  const rows = await db(env).all<{ id: number; type: string; name: string }>(
    "SELECT s.id,s.type,s.name FROM v2_server s JOIN v2_server_machine m ON m.id=s.machine_id WHERE m.id=? AND m.token_hash=? AND m.is_active=1 AND s.enabled=1 AND s.deleted_at IS NULL AND s.parent_id IS NULL ORDER BY s.sort,s.id LIMIT 2001",
    [machine.id, machine.token_hash],
  );
  if (rows.length > 2000)
    throw new ApiError(413, "机器节点数量超过 2000，请拆分机器");
  return rows;
}
export async function machineNodes(env: Env, machine: MachineIdentity) {
  return {
    nodes: await machineNodeList(env, machine),
    base_config: await nodeIntervals(env),
  };
}
const optionalMemory = z.object({
  total: safeInt.nullish().transform((v) => v ?? 0),
  used: safeInt.nullish().transform((v) => v ?? 0),
});
const speed = z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER).nullish();
export const machineStatusSchema = z.object({
  cpu: z.number().finite().min(0).max(100),
  mem: z.object({ total: safeInt, used: safeInt }),
  swap: optionalMemory.nullish().transform((v) => v ?? { total: 0, used: 0 }),
  disk: optionalMemory.nullish().transform((v) => v ?? { total: 0, used: 0 }),
  net: z.object({ in_speed: speed, out_speed: speed }).nullish(),
});
export async function reportMachineStatus(
  env: Env,
  machine: MachineIdentity,
  value: z.infer<typeof machineStatusSchema>,
): Promise<void> {
  const time = now(),
    minute = Math.floor(time / 60) * 60,
    d = db(env),
    gate = machineGuard(machine);
  const load = {
    cpu: value.cpu,
    mem: value.mem,
    swap: value.swap,
    disk: value.disk,
    updated_at: time,
    ...(value.net?.in_speed != null && value.net.out_speed != null
      ? { net: value.net }
      : {}),
  };
  // Keep the first valid sample each minute. The bounded ring does not need an unbounded DELETE.
  // Decimal CPU/network values are serialized as JSON to respect the integer-only D1 wrapper.
  const result = await d.batch([
    d.statement(`SELECT ${gate.sql} AS authorized`, gate.values),
    d.statement(
      `UPDATE v2_server_machine SET
      load_status=CASE WHEN last_load_at<? THEN ? ELSE load_status END,
      last_load_at=CASE WHEN last_load_at<? THEN ? ELSE last_load_at END,
      last_seen_at=? WHERE id=? AND token_hash=? AND is_active=1
      AND (last_load_at<? OR last_seen_at IS NULL OR last_seen_at<=?)`,
      [
        minute,
        JSON.stringify(load),
        minute,
        time,
        time,
        machine.id,
        machine.token_hash,
        minute,
        time - 60,
      ],
    ),
    d.statement(
      `INSERT INTO v2_server_machine_load_history(machine_id,slot,cpu,mem_total,mem_used,disk_total,disk_used,net_in_speed,net_out_speed,recorded_at)
      SELECT id,(last_load_at/60)%1440,json_extract(load_status,'$.cpu'),json_extract(load_status,'$.mem.total'),json_extract(load_status,'$.mem.used'),
        json_extract(load_status,'$.disk.total'),json_extract(load_status,'$.disk.used'),json_extract(load_status,'$.net.in_speed'),json_extract(load_status,'$.net.out_speed'),last_load_at
      FROM v2_server_machine WHERE id=? AND token_hash=? AND is_active=1 AND last_load_at>=?
      ON CONFLICT(machine_id,slot) DO UPDATE SET cpu=excluded.cpu,mem_total=excluded.mem_total,mem_used=excluded.mem_used,
        disk_total=excluded.disk_total,disk_used=excluded.disk_used,net_in_speed=excluded.net_in_speed,net_out_speed=excluded.net_out_speed,recorded_at=excluded.recorded_at
      WHERE v2_server_machine_load_history.recorded_at<?`,
      [machine.id, machine.token_hash, minute, minute],
    ),
  ]);
  if (
    (result[0]?.results[0] as { authorized?: number } | undefined)
      ?.authorized !== 1
  )
    throw new ApiError(403, "机器凭据已失效", "machine_auth_failed");
}

export const machineAdminRoutes = new Hono<AppEnv>();
const prefix = "/server/machine";
const machineInput = z.object({
  id: id.optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((v) => !/[\x00-\x1f\x7f]/.test(v)),
  notes: z.string().max(4000).nullable().optional(),
  is_active: z.boolean().optional(),
});
async function requireMachine(
  env: Env,
  machineId: number,
): Promise<MachineRow> {
  const row = await db(env).first<MachineRow>(
    "SELECT * FROM v2_server_machine WHERE id=?",
    [machineId],
  );
  if (!row) throw new ApiError(404, "机器不存在");
  return row;
}
// Keep the dashboard and its filters on the same heartbeat and load definitions.
const machineDirectory = `WITH directory AS (
  SELECT m.id,m.name,m.notes,m.is_active,m.last_seen_at,m.load_status,m.created_at,m.updated_at,
    (SELECT count(*) FROM v2_server s WHERE s.machine_id=m.id AND s.deleted_at IS NULL AND s.parent_id IS NULL) AS servers_count,
    CASE WHEN m.is_active=0 THEN 'inactive' WHEN coalesce(m.last_seen_at,0)=0 THEN 'never'
         WHEN m.last_seen_at>? THEN 'online' ELSE 'offline' END AS status,
    CASE WHEN json_extract(m.load_status,'$.cpu')>=85
           OR (json_extract(m.load_status,'$.mem.total')>0 AND json_extract(m.load_status,'$.mem.used')>=0.90*json_extract(m.load_status,'$.mem.total'))
           OR (json_extract(m.load_status,'$.disk.total')>0 AND json_extract(m.load_status,'$.disk.used')>=0.90*json_extract(m.load_status,'$.disk.total'))
         THEN 1 ELSE 0 END AS high_load
  FROM v2_server_machine m)`;
const directoryStatus = z.enum(["online", "offline", "inactive", "never"]);
const nodeCondition = {
  with_nodes: "servers_count > 0",
  idle_nodes: "servers_count = 0",
  high_load: "high_load = 1",
} as const;
const directoryFilters = z.object({
  search: z.string().trim().max(255).default(""),
  status: z.array(directoryStatus).max(4),
  nodes: z.array(z.enum(["with_nodes", "idle_nodes", "high_load"])).max(3),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  page_size: z.coerce.number().int().min(1).max(500).default(10),
});
type MachineListRow = Omit<MachineRow, "token_hash" | "last_load_at"> & {
  servers_count: number;
  status: z.infer<typeof directoryStatus>;
  high_load: number;
};
machineAdminRoutes.get(prefix + "/fetch", async (c) => {
  if (c.req.query("details") === "1") {
    const filter = directoryFilters.parse({
      ...c.req.query(),
      status: c.req.queries("status") ?? [],
      nodes: c.req.queries("nodes") ?? [],
    });
    const cutoff = now() - 300;
    const predicates: string[] = [];
    const bindings: SqlValue[] = [cutoff];
    if (filter.search) {
      predicates.push(
        "instr(lower(name || ' ' || coalesce(notes, '') || ' sid:' || id || ' ' || id), lower(?)) > 0",
      );
      bindings.push(filter.search);
    }
    if (filter.status.length) {
      predicates.push(
        "status IN (" + filter.status.map(() => "?").join(",") + ")",
      );
      bindings.push(...filter.status);
    }
    if (filter.nodes.length) {
      predicates.push(
        "(" +
          filter.nodes.map((value) => nodeCondition[value]).join(" OR ") +
          ")",
      );
    }
    const where = predicates.length ? " WHERE " + predicates.join(" AND ") : "";
    const d = db(c.env);
    const [summary, count, result] = await d.batch([
      d.statement(
        machineDirectory +
          ` SELECT count(*) AS total, count(*) FILTER(WHERE status='online') AS online,
        count(*) FILTER(WHERE status IN('offline','never')) AS offline, coalesce(sum(high_load),0) AS high_load, coalesce(sum(servers_count),0) AS nodes FROM directory`,
        [cutoff],
      ),
      d.statement(
        machineDirectory + " SELECT count(*) AS total FROM directory" + where,
        bindings,
      ),
      d.statement(
        machineDirectory +
          " SELECT * FROM directory" +
          where +
          " ORDER BY id DESC LIMIT ? OFFSET ?",
        [...bindings, filter.page_size, (filter.page - 1) * filter.page_size],
      ),
    ]);
    const items = (result!.results as MachineListRow[]).map((row) => ({
      ...row,
      is_active: !!row.is_active,
      high_load: !!row.high_load,
      load_status: row.load_status
        ? (JSON.parse(row.load_status) as unknown)
        : null,
    }));
    return c.json({
      data: {
        summary: summary!.results[0],
        items,
        total: (count!.results[0] as { total: number }).total,
        page: filter.page,
        per_page: filter.page_size,
      },
    });
  }
  const all = c.req.query("all") === "1";
  const rows = await db(c.env).all<MachineRow & { servers_count: number }>(
    "SELECT m.*,(SELECT COUNT(*) FROM v2_server s WHERE s.machine_id=m.id AND s.deleted_at IS NULL AND s.parent_id IS NULL) AS servers_count FROM v2_server_machine m ORDER BY m.id LIMIT ? OFFSET ?",
    [all ? 2001 : 50, all ? 0 : page(c)],
  );
  if (rows.length > 2000)
    throw new ApiError(413, "机器数量超过目录上限，请分页查询");
  return c.json({
    data: rows.map(
      ({ token_hash: _secret, last_load_at: _sample, ...row }) => ({
        ...row,
        is_active: !!row.is_active,
        load_status: row.load_status
          ? (JSON.parse(row.load_status) as unknown)
          : null,
      }),
    ),
  });
});
machineAdminRoutes.post(prefix + "/save", async (c) => {
  const value = await body(c, machineInput),
    d = db(c.env);
  if (value.id) {
    await requireMachine(c.env, value.id);
    const result = await d.batch([
      d.statement(
        "UPDATE v2_server_machine SET name=?,notes=CASE WHEN ?=1 THEN ? ELSE notes END,is_active=COALESCE(?,is_active),updated_at=unixepoch() WHERE id=? RETURNING id",
        [
          value.name,
          +(value.notes !== undefined),
          value.notes ?? null,
          value.is_active === undefined ? null : +value.is_active,
          value.id,
        ],
      ),
      audit(c.env, c.get("user").id, "machine.save", String(value.id)),
    ]);
    if (!result[0]?.results.length) throw new ApiError(404, "机器不存在");
    return c.json({ data: true });
  }
  const token = randomToken();
  const result = await d.batch([
    d.statement(
      "INSERT INTO v2_server_machine(name,notes,is_active,token_hash) VALUES(?,?,?,?) RETURNING id",
      [
        value.name,
        value.notes ?? null,
        +(value.is_active ?? true),
        await digest(token),
      ],
    ),
    // Names, notes and credentials never enter audit detail.
    d.statement(
      "INSERT INTO audit_log(actor_id,action,target,detail) VALUES(?,'machine.create',CAST(last_insert_rowid() AS TEXT),'{}')",
      [c.get("user").id],
    ),
  ]);
  const created = result[0]?.results[0] as { id: number };
  return c.json({
    data: {
      id: created.id,
      token,
      install_command: machineInstallCommand(
        c.get("site").api_url,
        token,
        created.id,
      ),
    },
  });
});
machineAdminRoutes.post(prefix + "/drop", async (c) => {
  const value = await body(c, z.object({ id }));
  await requireMachine(c.env, value.id);
  await db(c.env).batch([
    db(c.env).statement("DELETE FROM v2_server_machine WHERE id=?", [value.id]),
    audit(c.env, c.get("user").id, "machine.drop", String(value.id)),
  ]);
  return c.json({ data: true });
});
machineAdminRoutes.on(
  "POST",
  [prefix + "/resetToken", prefix + "/rotateToken"],
  async (c) => {
    const value = await body(c, z.object({ id })),
      token = randomToken(),
      d = db(c.env);
    await requireMachine(c.env, value.id);
    const result = await d.batch([
      d.statement(
        "UPDATE v2_server_machine SET token_hash=?,updated_at=unixepoch() WHERE id=? RETURNING id",
        [await digest(token), value.id],
      ),
      audit(c.env, c.get("user").id, "machine.rotate_token", String(value.id)),
    ]);
    if (!result[0]?.results.length) throw new ApiError(404, "机器不存在");
    return c.json({
      data: {
        id: value.id,
        token,
        install_command: machineInstallCommand(
          c.get("site").api_url,
          token,
          value.id,
        ),
      },
    });
  },
);
machineAdminRoutes.on(
  "GET",
  [prefix + "/nodes", prefix + "/getNodes"],
  async (c) => {
    const machineId = z.coerce
      .number()
      .pipe(id)
      .parse(c.req.query("machine_id"));
    await requireMachine(c.env, machineId);
    const rows = await db(c.env).all(
      "SELECT id,name,type,host,port,show,enabled,sort,machine_id FROM v2_server WHERE machine_id=? AND deleted_at IS NULL AND parent_id IS NULL ORDER BY sort,id LIMIT 2001",
      [machineId],
    );
    if (rows.length > 2000) throw new ApiError(413, "机器节点数量超过目录上限");
    return c.json({ data: rows });
  },
);
machineAdminRoutes.on(
  "GET",
  [prefix + "/history", prefix + "/loadHistory"],
  async (c) => {
    const value = z
      .object({
        machine_id: z.coerce.number().pipe(id),
        limit: z.coerce.number().int().min(10).max(1440).default(60),
        range_hours: z.coerce.number().int().min(1).max(24).default(24),
      })
      .parse(c.req.query());
    await requireMachine(c.env, value.machine_id);
    const rows = await db(c.env).all(
      "SELECT cpu,mem_total,mem_used,disk_total,disk_used,net_in_speed,net_out_speed,recorded_at FROM v2_server_machine_load_history WHERE machine_id=? AND recorded_at>? ORDER BY recorded_at DESC LIMIT ?",
      [value.machine_id, now() - value.range_hours * 3600, value.limit],
    );
    return c.json({ data: rows.reverse() });
  },
);
// Legacy endpoints cannot reveal a hash-only credential or reconstruct an install command.
machineAdminRoutes.on(
  ["GET", "POST"],
  [prefix + "/getToken", prefix + "/installCommand"],
  () => {
    throw new ApiError(
      409,
      "机器密钥仅在创建或轮换时返回，请轮换并更新节点配置",
      "machine_token_unrecoverable",
    );
  },
);
