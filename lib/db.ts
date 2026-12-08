// The user's view of the db tool's data (right panel): an expert's own tables, a page
// of rows, and editing one row. Same file and rules as mcp/db/server.ts: STRICT types,
// required columns, server-set meta columns, and data/db.sql rewritten after a change.
import fs from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { DB_DUMP_PATH, DB_PATH } from "./dataDir";
import { restoreFromDump, writeDump } from "../mcp/db/dump.ts";

export const PAGE_SIZE = 100;
const META_COLUMNS = ["created_at", "updated_at", "created_by"];

export class DbError extends Error {}

export interface DbColumn {
  name: string;
  type: "text" | "integer" | "real";
  required: boolean;
  // id and the meta columns: shown, never edited.
  auto: boolean;
}

export interface DbTable {
  name: string;
  description: string;
  rows: number;
  columns: DbColumn[];
}

export type DbRow = Record<string, string | number | null>;

const quote = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

function withDb<T>(fn: (db: DatabaseSync) => T, empty: T): T {
  if (!fs.existsSync(DB_PATH)) {
    if (!fs.existsSync(DB_DUMP_PATH)) return empty;
    restoreFromDump(DB_PATH, DB_DUMP_PATH);
  }
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const hasRegistry = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_tables'").get();
    return hasRegistry ? fn(db) : empty;
  } finally {
    db.close();
  }
}

function describe(db: DatabaseSync, owner: string, name: string): DbTable & { sql: string } {
  const meta = db.prepare("SELECT description FROM _tables WHERE owner = ? AND name = ?").get(owner, name) as
    | { description: string }
    | undefined;
  if (!meta) throw new DbError(`No table "${name}".`);
  const sql = quote(`${owner}__${name}`);
  const columns = (db.prepare(`PRAGMA table_info(${sql})`).all() as { name: string; type: string; notnull: number }[]).map(
    (c) => ({
      name: c.name,
      type: c.type.toLowerCase() as DbColumn["type"],
      required: c.notnull === 1,
      auto: c.name === "id" || META_COLUMNS.includes(c.name),
    }),
  );
  const { n } = db.prepare(`SELECT count(*) AS n FROM ${sql}`).get() as { n: number };
  return { name, description: meta.description, rows: n, columns, sql };
}

export function listTables(owner: string): DbTable[] {
  return withDb((db) => {
    const names = db.prepare("SELECT name FROM _tables WHERE owner = ? ORDER BY name").all(owner) as { name: string }[];
    return names.map(({ name }) => {
      const { sql: _, ...table } = describe(db, owner, name);
      return table;
    });
  }, []);
}

export function readRows(owner: string, name: string, offset: number) {
  return withDb((db) => {
    const { sql, ...table } = describe(db, owner, name);
    const rows = db.prepare(`SELECT * FROM ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(PAGE_SIZE, offset) as DbRow[];
    return { table, rows, total: table.rows, offset, limit: PAGE_SIZE };
  }, null);
}

// Values come from form fields as text: "" means empty (null), numbers are parsed
// for integer/real columns, and the column's required flag is checked here so the
// user gets a readable message instead of SQLite's constraint error.
export function updateRow(owner: string, name: string, id: number, values: Record<string, string | null>): DbRow {
  const row = withDb((db) => {
    const { sql, columns } = describe(db, owner, name);
    const keys = Object.keys(values);
    if (keys.length === 0) throw new DbError("Nothing to save.");
    const params: SQLInputValue[] = [];
    for (const key of keys) {
      const col = columns.find((c) => c.name === key);
      if (!col || col.auto) throw new DbError(`Column "${key}" can't be edited.`);
      const raw = values[key];
      let value: SQLInputValue = raw === null || raw.trim() === "" ? null : raw;
      if (value !== null && col.type !== "text") {
        const n = Number(raw!.trim());
        if (!Number.isFinite(n) || (col.type === "integer" && !Number.isInteger(n))) {
          throw new DbError(`${key}: expected ${col.type === "integer" ? "a whole number" : "a number"}.`);
        }
        value = n;
      }
      if (value === null && col.required) throw new DbError(`${key} is required.`);
      params.push(value);
    }
    const assignments = [...keys.map((k) => `${quote(k)} = ?`), "updated_at = ?"].join(", ");
    const r = db.prepare(`UPDATE ${sql} SET ${assignments} WHERE id = ?`).run(...params, new Date().toISOString(), id);
    if (Number(r.changes) === 0) throw new DbError(`No row with id ${id}.`);
    try {
      writeDump(db, DB_DUMP_PATH);
    } catch (e) {
      console.error(`[db] could not write ${DB_DUMP_PATH}: ${(e as Error).message}`);
    }
    return db.prepare(`SELECT * FROM ${sql} WHERE id = ?`).get(id) as DbRow;
  }, null);
  if (!row) throw new DbError(`No table "${name}".`);
  return row;
}
