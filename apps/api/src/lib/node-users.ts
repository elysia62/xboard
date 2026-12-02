import type { Env } from "../env";
import { ApiError, db, now } from "../lib";

type NodeUser = {
  id: number;
  uuid: string;
  speed_limit: number;
  device_limit: number;
};
type SnapshotUser = NodeUser & { expired_at: number | null };
type GroupSnapshot = {
  group_id: number;
  users_json: string | null;
  built_at: number | null;
};

const MAX_NODE_USERS = 5000;
const MAX_SNAPSHOT_BYTES = 1048576;
const tooManyUsers = () =>
  new ApiError(413, "节点授权用户超过 5000，请拆分权限组");

function snapshotUsers(rows: GroupSnapshot[]): NodeUser[] | null {
  const timestamp = now();
  const users = new Map<number, NodeUser>();
  for (const row of rows) {
    if (
      row.users_json === null ||
      row.built_at === null ||
      row.built_at > timestamp
    )
      return null;
    const entries: unknown = JSON.parse(row.users_json);
    if (!Array.isArray(entries) || entries.length > MAX_NODE_USERS)
      throw new Error("Invalid node user snapshot");
    for (const value of entries) {
      const user = value as SnapshotUser | null;
      if (
        !user ||
        !Number.isSafeInteger(user.id) ||
        user.id < 1 ||
        typeof user.uuid !== "string" ||
        !Number.isSafeInteger(user.speed_limit) ||
        user.speed_limit < 0 ||
        !Number.isSafeInteger(user.device_limit) ||
        user.device_limit < 0 ||
        (user.expired_at !== null && !Number.isSafeInteger(user.expired_at))
      )
        throw new Error("Invalid node user snapshot");
      // Expiry is the only authorization change that needs no database write.
      if (user.expired_at !== null && user.expired_at <= timestamp) continue;
      users.set(user.id, {
        id: user.id,
        uuid: user.uuid,
        speed_limit: user.speed_limit,
        device_limit: user.device_limit,
      });
    }
  }
  if (users.size > MAX_NODE_USERS) throw tooManyUsers();
  return [...users.values()].sort((a, b) => a.id - b.id);
}

/** D1 holds both the authoritative users and the shared, transactionally
 * invalidated snapshots. A request never combines groups from separate reads. */
export async function authorizedNodeUsers(
  env: Env,
  nodeId: number,
): Promise<NodeUser[]> {
  const d = db(env);
  const read = () =>
    d.all<GroupSnapshot>(
      `SELECT g.group_id,s.users_json,s.built_at FROM server_group_members g
       LEFT JOIN node_user_snapshot s ON s.group_id=g.group_id
       WHERE g.server_id=? ORDER BY g.group_id`,
      [nodeId],
    );
  try {
    const cached = snapshotUsers(await read());
    if (cached !== null) return cached;
    const timestamp = now();
    // The source read and publication are one SQLite statement. A concurrent
    // authorization change either precedes this build or invalidates it after;
    // a slow request cannot publish an older permission set over a newer one.
    // LIMIT bounds each group; an oversized group stays uncached and uses the
    // authoritative query below, which retains the global 5,000-user limit.
    await d.run(
      `UPDATE node_user_snapshot SET users_json=(
         SELECT CASE WHEN COUNT(*)<=${MAX_NODE_USERS}
           AND length(CAST(json_group_array(json_object('id',id,'uuid',uuid,
             'speed_limit',speed_limit,'device_limit',device_limit,'expired_at',expired_at)) AS BLOB))<=${MAX_SNAPSHOT_BYTES}
           THEN json_group_array(json_object('id',id,'uuid',uuid,
             'speed_limit',speed_limit,'device_limit',device_limit,'expired_at',expired_at)) END
         FROM (SELECT u.id,u.uuid,u.speed_limit,u.device_limit,u.expired_at
           FROM v2_user u WHERE u.group_id=node_user_snapshot.group_id
             AND u.banned=0 AND (u.expired_at IS NULL OR u.expired_at>?)
             AND u.plan_id IS NOT NULL AND u.u<u.transfer_enable-u.d
           ORDER BY u.id LIMIT ${MAX_NODE_USERS + 1})
       ),built_at=?
       WHERE group_id IN(SELECT group_id FROM server_group_members WHERE server_id=?)
         AND (users_json IS NULL OR built_at>?)`,
      [timestamp, timestamp, nodeId, timestamp],
    );
    const rebuilt = snapshotUsers(await read());
    if (rebuilt !== null) return rebuilt;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Cache reads, malformed entries or rebuild failures must not grant stale
    // access. The original source query remains the only fallback.
  }
  const users = await d.all<NodeUser>(
    "SELECT u.id,u.uuid,u.speed_limit,u.device_limit FROM v2_user u JOIN server_group_members g ON g.group_id=u.group_id WHERE g.server_id=? AND u.banned=0 AND (u.expired_at IS NULL OR u.expired_at>?) AND u.plan_id IS NOT NULL AND u.u<u.transfer_enable-u.d ORDER BY u.id LIMIT 5001",
    [nodeId, now()],
  );
  if (users.length > MAX_NODE_USERS) throw tooManyUsers();
  return users;
}
