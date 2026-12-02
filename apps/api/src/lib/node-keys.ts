import { ApiError } from "../lib";
import type { VlessKeyType } from "@xboard/contracts";
import { vless_mlkem_public_key } from "@xboard/wasm/worker";

export const encodeBase64 = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes));
const urlBytes = (value: string) =>
  Uint8Array.from(
    atob(value.replaceAll("-", "+").replaceAll("_", "/") + "="),
    (c) => c.charCodeAt(0),
  );

async function x25519Keys() {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const key = (await crypto.subtle.exportKey(
    "jwk",
    pair.privateKey,
  )) as JsonWebKey;
  if (!key.d || !key.x) throw new Error("X25519 export unavailable");
  return { private_key: key.d, public_key: key.x };
}

export async function vlessKeys(
  clientPrefix: string,
  serverPrefix: string,
  keyTypes: VlessKeyType[],
) {
  const pairs = await Promise.all(
    keyTypes.map((type) => {
      if (type === "x25519") return x25519Keys();
      const seed = crypto.getRandomValues(new Uint8Array(64));
      try {
        return {
          public_key: vless_mlkem_public_key(seed),
          private_key: encodeBase64(seed)
            .replaceAll("+", "-")
            .replaceAll("/", "_")
            .replace(/=+$/, ""),
        };
      } finally {
        seed.fill(0);
      }
    }),
  );
  return {
    encryption: [clientPrefix, ...pairs.map((pair) => pair.public_key)].join(
      ".",
    ),
    decryption: [serverPrefix, ...pairs.map((pair) => pair.private_key)].join(
      ".",
    ),
  };
}

export async function realityKeys() {
  return {
    ...(await x25519Keys()),
    short_id: Array.from(crypto.getRandomValues(new Uint8Array(8)), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join(""),
  };
}

/** Derive the public point from the private scalar instead of trusting a pasted pair. */
export async function validateRealityPair(
  privateKey: string,
  publicKey: string,
): Promise<void> {
  if (!privateKey && !publicKey) return;
  try {
    // RFC 8410 PKCS#8 wrapper for a 32-byte X25519 private scalar.
    const encoded = new Uint8Array(48);
    encoded.set([
      0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e,
      0x04, 0x22, 0x04, 0x20,
    ]);
    const scalar = urlBytes(privateKey),
      point = urlBytes(publicKey);
    if (scalar.length !== 32 || point.length !== 32)
      throw new Error("invalid_key");
    encoded.set(scalar, 16);
    const imported = await crypto.subtle.importKey(
      "pkcs8",
      encoded,
      { name: "X25519" },
      false,
      ["deriveBits"],
    );
    const base = new Uint8Array(32);
    base[0] = 9;
    const generator = await crypto.subtle.importKey(
      "raw",
      base,
      { name: "X25519" },
      false,
      [],
    );
    const algorithm = { name: "X25519", public: generator };
    const derived = new Uint8Array(
      await crypto.subtle.deriveBits(algorithm, imported, 256),
    );
    let diff = 0;
    for (let i = 0; i < 32; i++) diff |= derived[i]! ^ point[i]!;
    if (diff !== 0) throw new Error("key_mismatch");
  } catch {
    throw new ApiError(
      422,
      "Reality 公钥和私钥格式不正确或不匹配，请重新生成密钥对",
    );
  }
}
