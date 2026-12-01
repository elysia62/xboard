// Shared by runtime URL generation and deployment preflight. No request state.
const reserved = new Set([
  "api",
  "admin",
  "assets",
  "login",
  "register",
  "forgot-password",
  "reset-password",
  "dashboard",
  "subscription",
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
      "SUBSCRIBE_PATH must be a non-reserved lowercase path segment (1–32 characters)",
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
