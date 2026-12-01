import type { Env } from "./env";

const securityHeaders: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'",
};

function secured(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders))
    headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function serveAssets(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD")
    return secured(
      new Response("Method not allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      }),
    );
  // Reject ambiguous separators instead of choosing a different SPA after URL decoding.
  if (/%(?:2f|5c|00)/i.test(url.pathname))
    return secured(new Response("Invalid path", { status: 400 }));
  if (url.pathname === "/admin") {
    url.pathname = "/admin/";
    return secured(
      new Response(null, {
        status: 308,
        headers: { Location: url.toString() },
      }),
    );
  }
  const isAdmin = url.pathname.startsWith("/admin/");
  const leaf = url.pathname.split("/").at(-1) ?? "";
  const asset =
    leaf.includes(".") ||
    leaf.startsWith("_") ||
    url.pathname === "/assets" ||
    url.pathname.startsWith("/assets/") ||
    url.pathname === "/admin/assets" ||
    url.pathname.startsWith("/admin/assets/");
  if (!asset) {
    // html_handling:none avoids a redirect and preserves the original SPA deep link.
    url.pathname = isAdmin ? "/admin/index.html" : "/index.html";
    url.search = "";
  }
  if (!env.ASSETS)
    return secured(new Response("Static assets unavailable", { status: 503 }));
  return secured(await env.ASSETS.fetch(new Request(url, request)));
}
