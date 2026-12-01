import { apiConfig, root } from "./common";

// A deliberately local CLI. Verification codes have no HTTP preview endpoint.
if (Bun.argv.length !== 3 || Bun.argv[2] !== "--local")
  throw new Error(
    "Usage: bun run scripts/mail-preview.ts --local (remote preview is not supported)",
  );

const command = [
  "bun",
  "x",
  "wrangler",
  "d1",
  "execute",
  "DB",
  "--local",
  "--config",
  apiConfig,
  "--command",
  "SELECT id,to_email,subject,body,status,expires_at FROM mail_outbox WHERE body IS NOT NULL AND expires_at>unixepoch() ORDER BY created_at DESC LIMIT 20",
  "--json",
];
const process = Bun.spawn(command, {
  cwd: root,
  stdout: "pipe",
  stderr: "inherit",
});
const raw = await new Response(process.stdout).text();
if ((await process.exited) !== 0)
  throw new Error(
    "Cannot read local mail outbox; apply the latest local migrations first",
  );
const records = JSON.parse(raw) as {
  results?: {
    id: string;
    to_email: string;
    subject: string;
    body: string;
    status: string;
    expires_at: number;
  }[];
}[];
const rows = records.flatMap((value) => value.results ?? []);
if (!rows.length) console.log("No unexpired messages in the local outbox.");
for (const row of rows) {
  console.log(
    `\nTo: ${row.to_email}\nSubject: ${row.subject}\nStatus: ${row.status}\nExpires: ${new Date(row.expires_at * 1000).toISOString()}\n\n${row.body}`,
  );
}
