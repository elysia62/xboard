// Shared by runtime routing, settings validation and URL generation.
const reserved = new Set([
  "api",
  "admin",
  "assets",
  "cdn-cgi",
  "login",
  "register",
  "forgot-password",
  "reset-password",
  "dashboard",
  "subscription",
  "node",
  "traffic",
  "security",
  "knowledge",
  "notices",
  "renewal",
  "account",
  "profile",
  "plans",
]);

export function subscriptionPath(value: unknown = "s"): string {
  if (
    typeof value !== "string" ||
    !/^[a-z][a-z0-9_-]{0,31}$/.test(value) ||
    reserved.has(value)
  )
    throw new Error(
      "Subscription path must be a non-reserved lowercase path segment (1–32 characters)",
    );
  return value;
}

export function subscriptionUrl(
  origin: string,
  token: string,
  path?: string,
): string {
  return new URL(
    `/${subscriptionPath(path)}/${encodeURIComponent(token)}`,
    origin,
  ).toString();
}
