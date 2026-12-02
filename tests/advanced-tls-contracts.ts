import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyPairKeyObjectResult } from "node:crypto";
import { readFile } from "node:fs/promises";
import { encryptionSettings } from "../packages/contracts/src/advanced-tls";
import {
  initSync,
  validate_vless_encryption,
  validate_vless_keypair,
  vless_mlkem_public_key,
} from "../packages/wasm/generated/xboard_wasm.js";

initSync({
  module: await readFile(
    new URL("../packages/wasm/generated/xboard_wasm_bg.wasm", import.meta.url),
  ),
});
const pairs = Array.from({ length: 9 }, () => generateKeyPairSync("x25519"));
const publicKeys = pairs.map(
  ({ publicKey }) => publicKey.export({ format: "jwk" }).x!,
);
const privateKeys = pairs.map(
  ({ privateKey }) => privateKey.export({ format: "jwk" }).d!,
);
const pub = publicKeys[0]!,
  priv = privateKeys[0]!;
let cases = 0;

function check(
  label: string,
  client: string[],
  server: string[],
  clientValid: boolean,
  serverValid: boolean,
  paired = clientValid && serverValid,
) {
  cases++;
  const encryption = ["mlkem768x25519plus.native.0rtt", ...client].join(".");
  const decryption = ["mlkem768x25519plus.native.600s", ...server].join(".");
  const parsed = encryptionSettings.safeParse({
    enabled: true,
    encryption,
    decryption,
  });
  assert.equal(parsed.success, clientValid && serverValid, label + " TS");
  const secrets = [
    ...privateKeys,
    ...server.filter((part) => part.length >= 20),
  ];
  function redacted(error: unknown) {
    const message = String(error);
    assert.ok(
      secrets.every((secret) => !message.includes(secret)),
      label + " leaked a private key",
    );
    return true;
  }
  if (!parsed.success) redacted(parsed.error);
  for (const [valid, validate] of [
    [clientValid, () => validate_vless_encryption(encryption)],
    [paired, () => validate_vless_keypair(encryption, decryption)],
  ] as const) {
    if (valid) assert.doesNotThrow(validate, label + " WASM");
    else assert.throws(validate, redacted, label + " WASM");
  }
}

for (const count of [0, 1, 8, 9]) {
  const valid = count >= 1 && count <= 8;
  check(
    `${count} keys`,
    publicKeys.slice(0, count),
    privateKeys.slice(0, count),
    valid,
    valid,
  );
}
const fullPadding = ["100-35-35", ...Array<string>(15).fill("0-0-0")];
const paddingCases: [string, string[], boolean][] = [
  ["first fragment lower bound", ["100-35-35"], true],
  ["first fragment too small", ["100-34-35"], false],
  ["first fragment optional", ["99-35-35"], false],
  ["probability above 100", ["101-35-35"], false],
  ["reversed range", ["100-36-35"], false],
  ["maximum total length", ["100-35-35", "0-0-0", "0-0-65518"], true],
  ["total length overflow", ["100-35-35", "0-0-0", "0-0-65519"], false],
  ["maximum trailing delay", ["100-35-35", "100-0-60000"], true],
  ["delay overflow", ["100-35-35", "100-0-60001"], false],
  ["16 blocks ending in delay", fullPadding, true],
  ["17 blocks", [...fullPadding, "0-0-0"], false],
];
for (const [label, padding, valid] of paddingCases) {
  check(label + " client", [...padding, pub], [priv], valid, true);
  check(label + " server", [pub], [...padding, priv], true, valid);
}
check("client padding after key", [pub, "100-35-35"], [priv], false, true);
check("server padding after key", [pub], [priv, "100-35-35"], true, false);
// A final B has nonzero Base64url padding bits in a 43-character key.
for (const [label, malformed] of [
  ["padding bits", (key) => key.slice(0, -1) + "B"],
  ["padded encoding", (key) => key + "="],
  ["zero key", () => "A".repeat(43)],
] satisfies [string, (key: string) => string][]) {
  check(label + " client", [malformed(pub)], [priv], false, true);
  check(label + " server", [pub], [malformed(priv)], true, false);
}
// Bun implements AKP JWKs. The workspace's Node 18 type declarations predate them.
const generateKem = generateKeyPairSync as (
  algorithm: string,
) => KeyPairKeyObjectResult;
const kems = Array.from({ length: 9 }, () => {
  const { privateKey, publicKey } = generateKem("ml-kem-768");
  const seed = privateKey.export({ format: "jwk" }).priv;
  const publicBytes = publicKey.export({ format: "jwk" }).pub;
  assert.ok(typeof seed === "string" && typeof publicBytes === "string");
  assert.equal(
    vless_mlkem_public_key(Buffer.from(seed, "base64url")),
    publicBytes,
  );
  return { seed, publicBytes };
});
const { seed, publicBytes } = kems[0]!;
for (const count of [1, 8, 9]) {
  const keys = kems.slice(0, count);
  check(
    `${count} ML-KEM keys`,
    keys.map((k) => k.publicBytes),
    keys.map((k) => k.seed),
    count <= 8,
    count <= 8,
  );
}
check(
  "mixed chain",
  [pub, publicBytes, publicKeys[1]!],
  [priv, seed, privateKeys[1]!],
  true,
  true,
);
check(
  "mixed order mismatch",
  [pub, publicBytes],
  [seed, priv],
  true,
  true,
  false,
);
check("incorrect seed", [publicBytes], [kems[1]!.seed], true, true, false);
check("public key on server", [publicBytes], [publicBytes], true, false);
check("seed on client", [seed], [seed], false, true);
check(
  "noncanonical ML-KEM public encoding",
  [publicBytes.slice(0, -1) + "B"],
  [seed],
  false,
  true,
);
check(
  "noncanonical ML-KEM seed encoding",
  [publicBytes],
  [seed.slice(0, -1) + "B"],
  true,
  false,
);
const zeroSeed = Buffer.alloc(64);
check(
  "zero seed",
  [vless_mlkem_public_key(zeroSeed)],
  [zeroSeed.toString("base64url")],
  true,
  true,
);
// Probe both triplet coefficients and the last coefficient before the unrestricted 32-byte rho.
for (const [offset, triple, valid] of [
  [0, [0x00, 0x0d, 0], true], // 3328, 0
  [0, [0x01, 0x0d, 0], false], // 3329, 0
  [1149, [0, 0x10, 0xd0], false], // 0, 3329
  [1152, [255, 255, 255], true], // first bytes of rho
] as const) {
  const bytes = Buffer.alloc(1184);
  bytes.set(triple, offset);
  check(
    `ML-KEM public coefficient at ${offset} / ${triple}`,
    [bytes.toString("base64url")],
    [seed],
    valid,
    true,
    false,
  );
}
check(
  "zero public key satisfies modulus but differs from derived key",
  [Buffer.alloc(1184).toString("base64url")],
  [seed],
  true,
  true,
  false,
);
for (const length of [32, 63, 65, 1184]) {
  assert.throws(
    () => vless_mlkem_public_key(Buffer.alloc(length)),
    /64-byte seed/,
  );
}
check("count mismatch", publicKeys.slice(0, 2), [priv], true, true, false);
check(
  "order mismatch",
  publicKeys.slice(0, 2),
  privateKeys.slice(0, 2).reverse(),
  true,
  true,
  false,
);
check("wrong derived key", [pub], [privateKeys[1]!], true, true, false);
console.log(
  `✓ ${cases} VLESS TS/WASM cases cover ordered keys, padding bounds and secret-free errors`,
);
