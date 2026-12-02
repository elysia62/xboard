import type { SubscriptionInput } from "@xboard/contracts";

/** URI schemes from the pinned default Xboard theme:
 * https://github.com/cedar2025/Xboard/blob/d826a3b32f73bde24acce2a3ab033c6538ce121d/theme/Xboard/assets/umi.js
 * Keep the format explicit so imports and copied subscriptions share filters. */
export function clientImportUrl(
  subscription: string,
  format: SubscriptionInput["format"],
  title = "Xboard",
): string | null {
  if (!subscription) return null;
  let source: URL;
  try {
    source = new URL(subscription);
  } catch {
    return null;
  }
  if (source.protocol !== "https:" && source.protocol !== "http:") return null;
  source.searchParams.set("flag", format);
  const url = source.toString();
  const encoded = encodeURIComponent(url);
  const name = encodeURIComponent(title);
  switch (format) {
    case "clash":
    case "clashmeta":
      return `clash://install-config?url=${encoded}&name=${name}`;
    case "sing_box":
      return `sing-box://import-remote-profile?url=${encoded}#${name}`;
    case "surge":
      return `surge:///install-config?url=${encoded}&name=${name}`;
    case "stash":
      return `stash://install-config?url=${encoded}&name=${name}`;
    case "surfboard":
      return `surfboard:///install-config?url=${encoded}&name=${name}`;
    case "shadowrocket": {
      const value = btoa(String.fromCharCode(...new TextEncoder().encode(url)))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, "");
      return `shadowrocket://add/sub://${value}?remark=${name}`;
    }
    case "quantumult_x":
      return `quantumult-x:///update-configuration?remote-resource=${encodeURIComponent(JSON.stringify({ server_remote: [url + ", tag=" + title.replace(/[\r\n,]/g, " ")] }))}`;
    default:
      return null;
  }
}

/** Keep the server-issued token/path and unrelated query parameters when choosing QR protocols. */
export function subscriptionQrUrl(
  subscription: string,
  types: readonly string[] = [],
): string {
  if (!subscription) return "";
  const url = new URL(subscription);
  if (types.length) url.searchParams.set("types", types.join(","));
  return url.toString();
}
