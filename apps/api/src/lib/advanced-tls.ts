import type { protocolSettings } from "@xboard/contracts";
import {
  generate_ech_keypair,
  normalize_ech_config,
  validate_ech_keypair,
  validate_vless_keypair,
} from "@xboard/wasm/worker";
import { ApiError } from "../lib";
type ProtocolSettings = ReturnType<typeof protocolSettings.parse>;

export function echKeys(publicName: string): { key: string; config: string } {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  try {
    return JSON.parse(
      generate_ech_keypair(
        publicName,
        seed,
        crypto.getRandomValues(new Uint8Array(1))[0]!,
      ),
    ) as { key: string; config: string };
  } finally {
    seed.fill(0);
  }
}

/** No private value enters error text or public node projections. */
export function normalizeAdvancedTls(p: ProtocolSettings): ProtocolSettings {
  if (p.tls.ech.enabled) {
    try {
      if (p.tls.ech.config)
        p.tls.ech.config = normalize_ech_config(p.tls.ech.config);
      if (p.ech_private_key)
        validate_ech_keypair(p.tls.ech.config, p.ech_private_key);
    } catch {
      throw new ApiError(422, "ECH 配置或密钥不受支持、格式错误或配对不匹配");
    }
  }
  if (p.encryption.enabled) {
    try {
      validate_vless_keypair(p.encryption.encryption, p.encryption.decryption);
    } catch {
      throw new ApiError(422, "VLESS 加密与解密配置不受支持或密钥不匹配");
    }
  }
  return p;
}
