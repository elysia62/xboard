import { protocolSettings } from "@xboard/contracts";

/** Older rows allowed Xray's path-level ed option. Normalize on read so an
 * upgrade does not invalidate existing subscriptions; new writes are explicit. */
export function readProtocolSettings(serialized: string) {
  const value = JSON.parse(serialized) as Record<string, unknown>;
  const transport = value.transport;
  if (transport && typeof transport === "object" && !Array.isArray(transport)) {
    const fields = transport as Record<string, unknown>;
    if (
      fields.kind === "ws" &&
      typeof fields.path === "string" &&
      fields.path.includes("?")
    ) {
      const offset = fields.path.indexOf("?"),
        parts = fields.path.slice(offset + 1).split("&"),
        kept: string[] = [],
        sizes: number[] = [];
      for (const part of parts) {
        const query = new URLSearchParams(part);
        if (!query.has("ed")) {
          kept.push(part);
          continue;
        }
        const raw = query.get("ed")!;
        if (!/^[0-9]+$/.test(raw) || Number(raw) > 4096)
          throw new Error(
            "Stored WS early data is outside the supported range",
          );
        sizes.push(Number(raw));
      }
      if (sizes.length) {
        if (fields.max_early_data !== undefined)
          sizes.push(Number(fields.max_early_data));
        if (new Set(sizes).size !== 1)
          throw new Error("Stored WS early-data options conflict");
        const size = sizes[0]!;
        fields.path =
          fields.path.slice(0, offset) +
          (kept.length ? "?" + kept.join("&") : "");
        fields.max_early_data = size;
        fields.early_data_header_name ??= size ? "Sec-WebSocket-Protocol" : "";
      }
    }
  }
  return protocolSettings.parse(value);
}
