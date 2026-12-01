import assert from "node:assert/strict";
import { siteBrandingInput } from "../packages/contracts/src/site-branding";
import { machineInstallCommand } from "../apps/api/src/lib/machine-install";

assert.deepEqual(siteBrandingInput.parse({}), { logo: "", telegram_url: "" });
assert.deepEqual(
  siteBrandingInput.parse({
    logo: "https://assets.example.test/logo.png",
    telegram_url: "https://t.me/+example",
  }),
  {
    logo: "https://assets.example.test/logo.png",
    telegram_url: "https://t.me/+example",
  },
);
for (const logo of [
  "javascript:alert(1)",
  "data:image/svg+xml,<svg/>",
  "https://user:password@example.test/logo.png",
  "http://example.test/logo.png",
])
  assert.equal(siteBrandingInput.safeParse({ logo }).success, false);
for (const telegram_url of [
  "https://t.me.evil.test/group",
  "https://t.me/",
  "javascript:alert(1)",
  "https://user:secret@t.me/group",
])
  assert.equal(siteBrandingInput.safeParse({ telegram_url }).success, false);
const escaped = machineInstallCommand(
  "https://panel.example.test/path?unused=1",
  "token'$(touch /tmp/unsafe)",
  42,
);
assert.equal(
  escaped,
  `curl -fsSL https://raw.githubusercontent.com/cedar2025/xboard-node/dev/install.sh | sudo bash -s -- --mode machine --panel 'https://panel.example.test' --token 'token'"'"'$(touch /tmp/unsafe)' --machine-id 42`,
);
console.log(
  "✓ Public branding rejects executable URLs and credential-bearing URLs; machine installer arguments preserve shell boundaries",
);
