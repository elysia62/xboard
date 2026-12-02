import assert from "node:assert/strict";
import { siteBrandingInput } from "../packages/contracts/src/site-branding";
import { telegramConfigInput } from "../packages/contracts/src/telegram";
import { machineInstallCommand } from "../apps/api/src/lib/machine-install";

assert.deepEqual(siteBrandingInput.parse({}), {
  logo: "",
  site_description: "",
});
assert.deepEqual(
  siteBrandingInput.parse({
    logo: "https://assets.example.test/logo.png",
    site_description: "订阅服务",
  }),
  {
    logo: "https://assets.example.test/logo.png",
    site_description: "订阅服务",
  },
);
for (const logo of [
  "javascript:alert(1)",
  "data:image/svg+xml,<svg/>",
  "https://user:password@example.test/logo.png",
  "http://example.test/logo.png",
])
  assert.equal(siteBrandingInput.safeParse({ logo }).success, false);
for (const telegram_discuss_link of [
  "https://t.me.evil.test/group",
  "https://t.me/",
  "javascript:alert(1)",
  "https://user:secret@t.me/group",
])
  assert.equal(
    telegramConfigInput.safeParse({
      telegram_discuss_link,
      telegram_webhook_url: "",
      telegram_bot_enable: false,
      revision: 0,
    }).success,
    false,
  );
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
