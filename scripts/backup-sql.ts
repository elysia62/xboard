import { createReadStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

// Preserve quoted data and comments within schema definitions. Only leading
// dump comments are discarded, so statement classification remains unambiguous.
// A dump can be much larger than RAM; only the current statement is buffered.
export async function* sqlStatements(path: string): AsyncGenerator<string> {
  const input = createReadStream(path, { encoding: "utf8" });
  let buffer = "",
    word = "",
    quote = "",
    carry = "",
    lineComment = false,
    blockComment = false,
    preserveComment = false,
    trigger = false,
    depth = 0;
  let leadingWords: string[] = [];
  const flushWord = () => {
    const token = word.toUpperCase();
    if (!token) return;
    if (leadingWords.length < 3) leadingWords.push(token);
    if (
      token === "TRIGGER" &&
      leadingWords[0] === "CREATE" &&
      (leadingWords[1] === "TRIGGER" ||
        (["TEMP", "TEMPORARY"].includes(leadingWords[1] ?? "") &&
          leadingWords[2] === "TRIGGER"))
    )
      trigger = true;
    if (trigger && (token === "BEGIN" || token === "CASE")) depth++;
    if (trigger && token === "END") depth--;
    word = "";
  };
  async function* chunks() {
    for await (const chunk of input) yield String(chunk);
    yield ""; // Flush the final lookahead character without altering quoted newlines.
  }
  try {
    for await (const chunk of chunks()) {
      const text = carry + chunk;
      const end = chunk ? text.length - 1 : text.length;
      let index = 0;
      for (; index < end; index++) {
        const character = text[index]!,
          next = text[index + 1];
        if (lineComment) {
          if (preserveComment) buffer += character;
          if (character === "\n") {
            lineComment = false;
            if (!preserveComment) buffer += "\n";
          }
          continue;
        }
        if (blockComment) {
          if (preserveComment) buffer += character;
          if (character === "*" && next === "/") {
            blockComment = false;
            index++;
            buffer += preserveComment ? "/" : " ";
          }
          continue;
        }
        if (quote) {
          buffer += character;
          if (character === quote) {
            if (next === quote && quote !== "]") {
              buffer += next;
              index++;
            } else quote = "";
          }
          continue;
        }
        if (character === "-" && next === "-") {
          flushWord();
          lineComment = true;
          preserveComment = buffer.trim().length > 0;
          if (preserveComment) buffer += "--";
          index++;
          continue;
        }
        if (character === "/" && next === "*") {
          flushWord();
          blockComment = true;
          preserveComment = buffer.trim().length > 0;
          if (preserveComment) buffer += "/*";
          index++;
          continue;
        }
        buffer += character;
        if (
          character === "'" ||
          character === '\"' ||
          character === "`" ||
          character === "["
        ) {
          flushWord();
          quote = character === "[" ? "]" : character;
          continue;
        }
        if (/[A-Za-z0-9_]/.test(character)) {
          word += character;
          continue;
        }
        flushWord();
        if (character === ";" && (!trigger || depth === 0)) {
          if (buffer.trim()) yield buffer.trim();
          buffer = "";
          leadingWords = [];
          trigger = false;
          depth = 0;
        }
      }
      carry = text.slice(index);
    }
    flushWord();
    if (quote || blockComment || (trigger && depth !== 0))
      throw new Error(
        "D1 export contains an incomplete quoted value, comment or trigger",
      );
    if (buffer.trim())
      yield lineComment && preserveComment
        ? buffer.trim() + "\n;"
        : buffer.trim().replace(/;?$/, ";");
  } finally {
    input.destroy();
  }
}

export const BACKUP_FORMAT = "xboard-d1-tables-data-schema-v1";
export async function normalizeExport(
  raw: string,
  output: string,
): Promise<{ tables: number; data: number; definitions: number }> {
  const counts = { tables: 0, data: 0, definitions: 0 };
  const phases = ["tables", "data", "definitions"] as const;
  const paths = phases.map((phase) =>
    resolve(dirname(output), `restore-${phase}.sql`),
  );
  const handles = await Promise.all(
    paths.map((path) => open(path, "wx", 0o600)),
  );
  try {
    for await (const statement of sqlStatements(raw)) {
      let phase: 0 | 1 | 2;
      if (/^CREATE\s+TABLE\b/i.test(statement)) phase = 0;
      else if (
        /^INSERT\s+INTO\b/i.test(statement) ||
        /^DELETE\s+FROM\s+["`\[]?sqlite_sequence["`\]]?\s*;?$/i.test(statement)
      )
        phase = 1;
      else if (
        /^CREATE\s+(?:(?:UNIQUE\s+)?INDEX|TRIGGER|VIEW)\b/i.test(statement)
      )
        phase = 2;
      else if (
        /^PRAGMA\s+(?:defer_foreign_keys|foreign_keys)\s*=/i.test(statement) ||
        /^(?:BEGIN(?:\s+TRANSACTION)?|COMMIT|END\s+TRANSACTION)\s*;?$/i.test(
          statement,
        )
      )
        continue;
      else
        throw new Error(
          "Unsupported statement in D1 export; original database was not modified and no backup was published",
        );
      counts[phases[phase]]++;
      await handles[phase]!.writeFile(statement + "\n");
    }
    if (!counts.tables)
      throw new Error("D1 export contains no tables; no backup was published");
  } finally {
    await Promise.all(handles.map((handle) => handle.close()));
  }
  const result = await open(output, "wx", 0o600);
  try {
    await result.writeFile(
      `-- ${BACKUP_FORMAT}\n-- Restore into empty D1 using wrangler d1 execute --file (one transaction).\nPRAGMA defer_foreign_keys=TRUE;\n`,
    );
    for (const path of paths)
      for await (const chunk of createReadStream(path))
        await result.writeFile(chunk);
    // Do not turn deferred foreign keys off: D1 checks them when its transaction commits.
  } finally {
    await result.close();
    await Promise.all(paths.map((path) => rm(path, { force: true })));
  }
  return counts;
}
