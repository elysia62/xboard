import { readFile } from "node:fs/promises";
import type { TestDatabase } from "./test-types.ts";

export async function schemaStatements() {
  const sql = await readFile(
    new URL("../packages/database/migrations/0001_schema.sql", import.meta.url),
    "utf8",
  );
  return statements(sql);
}

export async function installSchema(db: TestDatabase) {
  const queries = await schemaStatements();
  await db.batch(queries.map((sql) => db.prepare(sql)));
}

// Split SQLite statements without breaking trigger bodies, strings, or comments.
export function statements(sql: string) {
  const result = [];
  let buffer = "",
    word = "",
    quote = "",
    lineComment = false,
    blockComment = false;
  let trigger = false,
    depth = 0;
  const flushWord = () => {
    const token = word.toUpperCase();
    if (
      token === "TRIGGER" &&
      /^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(buffer)
    )
      trigger = true;
    if (trigger && (token === "BEGIN" || token === "CASE")) depth++;
    if (trigger && token === "END") depth--;
    word = "";
  };
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]!,
      next = sql[i + 1];
    if (lineComment) {
      if (c === "\n") {
        lineComment = false;
        buffer += "\n";
      }
      continue;
    }
    if (blockComment) {
      if (c === "*" && next === "/") {
        blockComment = false;
        i++;
        buffer += " ";
      }
      continue;
    }
    if (quote) {
      buffer += c;
      if (c === quote) {
        if (next === quote) {
          buffer += next;
          i++;
        } else quote = "";
      }
      continue;
    }
    if (c === "-" && next === "-") {
      flushWord();
      lineComment = true;
      i++;
      continue;
    }
    if (c === "/" && next === "*") {
      flushWord();
      blockComment = true;
      i++;
      continue;
    }
    buffer += c;
    if (c === "'" || c === '"' || c === "`") {
      flushWord();
      quote = c;
      continue;
    }
    if (/[A-Za-z0-9_]/.test(c)) {
      word += c;
      continue;
    }
    flushWord();
    if (c === ";" && (!trigger || depth === 0)) {
      if (buffer.trim()) result.push(buffer.trim());
      buffer = "";
      trigger = false;
      depth = 0;
    }
  }
  flushWord();
  if (buffer.trim()) result.push(buffer.trim());
  return result;
}
