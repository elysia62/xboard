import { z } from "./validation";

type PatternMessage = "root" | "fragment" | "nonce" | "padding" | "entropy";
const MAX_U64 = (1n << 64n) - 1n;

/** Read only the Mieru TrafficPattern wire contract we can preserve in both
 * runtimes. Reject protobuf's permissive duplicate/unknown field behavior. */
function patternMessage(bytes: Uint8Array, kind: PatternMessage): void {
  let offset = 0;
  const seen = new Set<number>(),
    values = new Map<number, bigint>();
  let prefixes = 0;
  const invalid = (): never => {
    throw new Error("Invalid Mieru traffic pattern");
  };
  const varint = (): bigint => {
    let value = 0n;
    for (let i = 0; i < 10; i++) {
      const byte = bytes[offset++];
      if (byte === undefined || (i === 9 && byte > 1)) return invalid();
      value |= BigInt(byte & 127) << BigInt(i * 7);
      if (!(byte & 128)) {
        if (i > 0 && byte === 0) invalid();
        return value;
      }
    }
    return invalid();
  };
  const lengthDelimited = (): Uint8Array => {
    const size = varint();
    if (size > BigInt(bytes.length - offset)) invalid();
    const end = offset + Number(size),
      part = bytes.subarray(offset, end);
    offset = end;
    return part;
  };
  while (offset < bytes.length) {
    const tag = varint();
    if (tag > 50n) invalid();
    const field = Number(tag >> 3n),
      wire = Number(tag & 7n);
    const maxField = kind === "root" ? 6 : kind === "nonce" ? 5 : 2;
    if (field < 1 || field > maxField) invalid();
    const repeated = kind === "nonce" && field === 5;
    if (seen.has(field) && !repeated) invalid();
    seen.add(field);
    const nested = kind === "root" && field >= 3;
    if (nested || repeated) {
      if (wire !== 2) invalid();
      const part = lengthDelimited();
      if (nested) {
        const children: PatternMessage[] = [
          "fragment",
          "nonce",
          "padding",
          "entropy",
        ];
        patternMessage(part, children[field - 3]!);
      } else {
        if (++prefixes > 64 || part.length > 24 || part.length % 2) invalid();
        for (const byte of part)
          if (!(
            (byte >= 48 && byte <= 57) ||
            (byte >= 65 && byte <= 70) ||
            (byte >= 97 && byte <= 102)
          ))
            invalid();
      }
      continue;
    }
    if (wire !== 0) invalid();
    const value = varint();
    let valid: boolean;
    if (kind === "root")
      valid =
        field === 1
          ? value <= 2147483647n ||
            (value >= 18446744071562067968n && value <= MAX_U64)
          : value <= 1n;
    else if (kind === "fragment") valid = value <= (field === 1 ? 1n : 100n);
    else if (kind === "nonce")
      valid = value <= (field === 1 ? 3n : field === 2 ? 1n : 12n);
    else if (kind === "padding") valid = value <= 255n;
    else
      valid =
        field === 1
          ? value <= 4n
          : value <= 15n || (value <= 240n && value % 16n === 0n);
    if (!valid) invalid();
    values.set(field, value);
  }
  if (
    kind === "nonce" &&
    values.has(3) &&
    values.has(4) &&
    values.get(3)! > values.get(4)!
  )
    invalid();
}

export function validMieruTrafficPattern(value: string): boolean {
  if (value.length > 4096 || value.length % 4 !== 0) return false;
  try {
    const raw = atob(value);
    if (btoa(raw) !== value) return false;
    patternMessage(
      Uint8Array.from(raw, (c) => c.charCodeAt(0)),
      "root",
    );
    return true;
  } catch {
    return false;
  }
}

export const mieruSettings = z.strictObject({
  transport: z.enum(["TCP", "UDP"]).default("TCP"),
  traffic_pattern: z
    .string()
    .max(4096)
    .refine(
      validMieruTrafficPattern,
      "流量特征须为规范 Base64 编码的有效 Mieru TrafficPattern；留空使用内核默认值",
    )
    .default(""),
});
