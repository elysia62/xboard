import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { existsSync } from "node:fs";
import type { Miniflare, MiniflareOptions } from "miniflare";
import type { LaunchOptions } from "@playwright/test";
import { required } from "./test-types.ts";

const root = fileURLToPath(new URL("../apps/web/dist/", import.meta.url));
const mimes: Record<string, string> = {
  ".html": "text/html;charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".txt": "text/plain;charset=utf-8",
};
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ??
  [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/brave-origin",
  ].find(existsSync);
export const browserOptions: LaunchOptions = {
  headless: true,
  ...(executablePath ? { executablePath } : {}),
  args: ["--no-sandbox"],
};

/** ASSETS fixture only: exact files and headers, with html_handling: none. */
export async function createAssets(): Promise<
  NonNullable<MiniflareOptions["outboundService"]>
> {
  type HeaderRule = { match: RegExp; values: [string, string][] };
  const rules: HeaderRule[] = [];
  let current: HeaderRule | undefined;
  for (const line of (await readFile(join(root, "_headers"), "utf8")).split(
    /\r?\n/,
  )) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      current = {
        match: new RegExp(
          "^" +
            line
              .trim()
              .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
              .replaceAll("*", ".*") +
            "$",
        ),
        values: [],
      };
      rules.push(current);
      continue;
    }
    const match = line.match(/^\s+([^:]+):\s*(.+)$/);
    assert.ok(current && match, "Unexpected static asset header rule");
    current.values.push([required(match[1]), required(match[2])]);
  }
  return async (request: Request) => {
    const pathname = new URL(request.url).pathname;
    const headers = new Headers();
    for (const rule of rules)
      if (rule.match.test(pathname))
        for (const [key, value] of rule.values) headers.set(key, value);
    headers.set("cache-control", "no-store");
    const decoded = decodeURIComponent(pathname);
    const target = resolve(root, "." + decoded);
    const privateFile =
      /^\/(?:_worker\.js(?:\/|$)|_headers$|_routes\.json$|\.assetsignore$)/.test(
        decoded,
      );
    if (!target.startsWith(resolve(root) + sep) || privateFile)
      return new Response(null, { status: 404, headers });
    try {
      const bytes = await readFile(target);
      headers.set(
        "content-type",
        mimes[extname(target)] ?? "application/octet-stream",
      );
      return new Response(
        request.method === "HEAD" ? null : new Uint8Array(bytes),
        {
          headers,
        },
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === "EISDIR")
      )
        return new Response(null, { status: 404, headers });
      throw error;
    }
  };
}

/** Every browser request reaches the compiled unified Worker; no local app/API routing. */
export async function serveWorker({
  worker,
  onError = () => {},
}: {
  worker: () => Pick<Miniflare, "dispatchFetch">;
  onError?: (error: Error) => void;
}) {
  const address = () => {
    const value = server.address();
    assert.ok(value && typeof value === "object");
    return value;
  };
  const server = createServer(async (incoming, outgoing) => {
    try {
      const headers = new Headers();
      for (const [key, value] of Object.entries(incoming.headers))
        if (value && !["host", "content-length", "connection"].includes(key))
          headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      headers.set("cf-connecting-ip", "192.0.2.70");
      const response = await worker().dispatchFetch(
        `http://127.0.0.1:${address().port}${incoming.url}`,
        {
          method: incoming.method ?? "GET",
          headers: Object.fromEntries(headers),
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        },
      );
      outgoing.statusCode = response.status;
      for (const [key, value] of response.headers)
        if (key !== "set-cookie") outgoing.setHeader(key, value);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) outgoing.setHeader("set-cookie", cookies);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      onError(error instanceof Error ? error : new Error(String(error)));
      outgoing.writeHead(500).end("Worker fixture failure");
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    origin: "http://127.0.0.1:" + address().port,
    close: () =>
      new Promise<void>((done, reject) =>
        server.close((error) => (error ? reject(error) : done())),
      ),
  };
}
