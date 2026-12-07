// Text dump of the whole database, committed to git instead of the binary file.
// CREATE statements as SQLite stored them (STRICT, added columns included), then one
// INSERT per row, in a fixed order so diffs stay small. No sqlite3 CLI needed.
import fs from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

function literal(v: SQLOutputValue): string {
  if (v === null) return "NULL";
  if (typeof v === "number" || typeof v === "bigint") return String(v);
  if (v instanceof Uint8Array) return `X'${Buffer.from(v).toString("hex")}'`;
  return `'${v.replace(/'/g, "''")}'`;
}

export function dumpSql(db: DatabaseSync): string {
  const objects = db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC, name",
    )
    .all() as { type: string; name: string; sql: string }[];
  const lines = ["-- expert-chat db dump. Restored automatically when db.sqlite is missing.", "BEGIN;"];
  for (const o of objects) {
    lines.push(`${o.sql};`);
    if (o.type !== "table") continue;
    for (const row of db.prepare(`SELECT * FROM ${ident(o.name)} ORDER BY rowid`).all()) {
      const cols = Object.keys(row).map(ident).join(", ");
      const values = Object.values(row).map(literal).join(", ");
      lines.push(`INSERT INTO ${ident(o.name)} (${cols}) VALUES (${values});`);
    }
  }
  lines.push("COMMIT;", "");
  return lines.join("\n");
}

// Holds SQLite's write lock while dumping and renaming, so dumps land in the same
// order as the writes they follow, even with several expert processes at once.
export function writeDump(db: DatabaseSync, dumpPath: string): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const tmp = `${dumpPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, dumpSql(db), "utf-8");
    fs.renameSync(tmp, dumpPath);
  } finally {
    db.exec("COMMIT");
  }
}

export function restoreFromDump(dbPath: string, dumpPath: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(fs.readFileSync(dumpPath, "utf-8"));
  } finally {
    db.close();
  }
}
