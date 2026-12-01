/** Deployment-only Cloudflare client. Never imported by Worker or browser code. */
export interface CloudEnvelope<T> {
  success: boolean;
  result: T;
  errors?: { code: number; message?: string }[];
  result_info?: { total_pages?: number };
}
export class CloudError extends Error {
  constructor(
    readonly status: number,
    readonly codes: number[],
    action: string,
  ) {
    // Provider bodies can include account identifiers or echoed input; log only codes.
    super(
      `Cloudflare ${action} failed (HTTP ${status}; codes ${codes.join(",") || "unknown"}). Check account and token permissions.`,
    );
  }
}
export class CloudResources {
  constructor(
    readonly account: string,
    private readonly token: string,
    private readonly transport: typeof fetch = fetch,
  ) {
    if (!/^[a-f0-9]{32}$/i.test(account) || !token.trim())
      throw new Error(
        "Set CLOUDFLARE_ACCOUNT_ID (32 hex) and CLOUDFLARE_API_TOKEN in build secrets.",
      );
  }
  async request<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<CloudEnvelope<T>> {
    if (!path.startsWith("/") || path.includes(".."))
      throw new Error("Invalid Cloudflare resource path");
    let response: Response;
    try {
      response = await this.transport(
        `https://api.cloudflare.com/client/v4/accounts/${this.account}${path}`,
        {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(30000),
          headers: {
            Authorization: `Bearer ${this.token}`,
            "Content-Type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
    } catch {
      throw new Error(
        `Cloudflare ${method} ${path.split("?")[0]} could not be confirmed. Retry deployment; resource names will be reconciled first.`,
      );
    }
    let data: CloudEnvelope<T>;
    try {
      data = (await response.json()) as CloudEnvelope<T>;
    } catch {
      throw new CloudError(
        response.status,
        [],
        method + " " + path.split("?")[0],
      );
    }
    if (!response.ok || data.success !== true)
      throw new CloudError(
        response.status,
        (data.errors ?? []).map((e) => e.code),
        method + " " + path.split("?")[0],
      );
    return data;
  }
  async list<T>(path: string): Promise<T[]> {
    const rows: T[] = [];
    for (let page = 1; page <= 1000; page++) {
      const value = await this.request<T[]>(
        `${path}?per_page=100&page=${page}`,
      );
      if (!Array.isArray(value.result))
        throw new Error("Unexpected Cloudflare list response");
      rows.push(...value.result);
      if (
        value.result.length < 100 ||
        (value.result_info?.total_pages !== undefined &&
          page >= value.result_info.total_pages)
      )
        return rows;
    }
    throw new Error(
      "Cloudflare resource list exceeded 100000 entries; configure explicit resource IDs.",
    );
  }
  async database(name: string, id?: string): Promise<string> {
    type DB = { uuid: string; name: string };
    if (id) {
      const db = (await this.request<DB>(`/d1/database/${id}`)).result;
      if (db.uuid !== id || db.name !== name)
        throw new Error(
          "Configured D1 name and ID do not match the selected account",
        );
      return id;
    }
    const find = async () =>
      unique(
        (await this.list<DB>("/d1/database")).filter((r) => r.name === name),
        "D1 database",
      );
    const old = await find();
    if (old) return databaseId(old.uuid);
    try {
      return databaseId(
        (await this.request<DB>("/d1/database", "POST", { name })).result.uuid,
      );
    } catch (error) {
      // A concurrent create or lost success response is resolved by name, not text matching.
      const created = await find();
      if (created) return databaseId(created.uuid);
      throw error;
    }
  }
  async namespace(title: string, id?: string): Promise<string> {
    type Namespace = { id: string; title: string };
    const rows = await this.list<Namespace>("/storage/kv/namespaces");
    if (id) {
      if (!rows.some((r) => r.id === id))
        throw new Error(
          "Configured KV namespace is not in the selected account",
        );
      return namespaceId(id);
    }
    const found = unique(
      rows.filter((r) => r.title === title),
      "KV namespace",
    );
    if (found) return namespaceId(found.id);
    try {
      return namespaceId(
        (
          await this.request<Namespace>("/storage/kv/namespaces", "POST", {
            title,
          })
        ).result.id,
      );
    } catch (error) {
      const raced = unique(
        (await this.list<Namespace>("/storage/kv/namespaces")).filter(
          (r) => r.title === title,
        ),
        "KV namespace",
      );
      if (raced) return namespaceId(raced.id);
      throw error;
    }
  }
  async workerOrigin(worker: string): Promise<string> {
    const { subdomain } = (
      await this.request<{ subdomain: string }>("/workers/subdomain")
    ).result;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain))
      throw new Error(
        "Register a workers.dev subdomain in Cloudflare before deploying, or configure a custom API_URL.",
      );
    return `https://${worker}.${subdomain}.workers.dev`;
  }
}
function unique<T>(rows: T[], label: string): T | undefined {
  if (rows.length > 1)
    throw new Error(`Ambiguous ${label} name; set an explicit resource ID.`);
  return rows[0];
}
function databaseId(id: string): string {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
    throw new Error("Invalid D1 ID returned by Cloudflare");
  return id;
}
function namespaceId(id: string): string {
  if (!/^[a-f0-9]{32}$/i.test(id))
    throw new Error("Invalid KV ID returned by Cloudflare");
  return id;
}
