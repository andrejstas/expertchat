// Built-in "db" MCP server: structured tables an expert owns, in one SQLite file.
// The app spawns one process per expert turn (lib/mcp.ts) with the caller's id in
// EXPERT_CHAT_EXPERT_ID, so ownership is enforced here, not by the model.
// No raw SQL: table and column names are checked against the registry and
// PRAGMA table_info, values are always bound parameters.
import fs from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { restoreFromDump, writeDump } from "./dump.ts";

const EXPERT = process.env.EXPERT_CHAT_EXPERT_ID ?? "";
const DB_PATH = process.env.EXPERT_CHAT_DB_PATH ?? "";
// Optional: text dump rewritten after every write; the database is rebuilt from it
// when db.sqlite is missing (e.g. data/ freshly cloned on another machine).
const DUMP_PATH = process.env.EXPERT_CHAT_DB_DUMP_PATH ?? "";
// Same rule as lib/expertId.ts. Expert ids have no "_", so in "<expert>__<table>"
// the first "_" always ends the owner and two owners can never map to one name.
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(EXPERT) || !DB_PATH) {
  console.error("db server: EXPERT_CHAT_EXPERT_ID and EXPERT_CHAT_DB_PATH are required");
  process.exit(1);
}

if (DUMP_PATH && !fs.existsSync(DB_PATH) && fs.existsSync(DUMP_PATH)) {
  restoreFromDump(DB_PATH, DUMP_PATH);
}
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
db.exec(`CREATE TABLE IF NOT EXISTS _tables (
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner, name)
) STRICT`);

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const AUTO_COLUMNS = ["id", "created_at", "updated_at", "created_by"];
const TYPES = { text: "TEXT", integer: "INTEGER", real: "REAL" } as const;
const MAX_ROWS = 500;

type Scalar = string | number | boolean | null;

const quote = (ident: string) => `"${ident.replace(/"/g, '""')}"`;
const physical = (table: string) => quote(`${EXPERT}__${table}`);
const now = () => new Date().toISOString();
const bind = (v: Scalar): SQLInputValue => (typeof v === "boolean" ? (v ? 1 : 0) : v);

class UserError extends Error {}

function ownTables(): string[] {
  return (db.prepare("SELECT name FROM _tables WHERE owner = ? ORDER BY name").all(EXPERT) as { name: string }[])
    .map((r) => r.name);
}

function requireTable(table: string): void {
  if (!db.prepare("SELECT 1 FROM _tables WHERE owner = ? AND name = ?").get(EXPERT, table)) {
    const mine = ownTables();
    throw new UserError(`No table "${table}". Your tables: ${mine.length ? mine.join(", ") : "none yet"}.`);
  }
}

interface ColumnInfo { name: string; type: string; notnull: number }

function columnsOf(table: string): ColumnInfo[] {
  return db.prepare(`PRAGMA table_info(${physical(table)})`).all() as unknown as ColumnInfo[];
}

function checkColumns(table: string, names: string[], { writable }: { writable: boolean }): void {
  const known = columnsOf(table).map((c) => c.name);
  for (const n of names) {
    if (!known.includes(n)) throw new UserError(`Table "${table}" has no column "${n}". Columns: ${known.join(", ")}.`);
    if (writable && AUTO_COLUMNS.includes(n)) throw new UserError(`"${n}" is set automatically.`);
  }
}

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const columnDef = z.object({
  name: z.string().regex(NAME).describe("lowercase letters, digits, _"),
  type: z.enum(["text", "integer", "real"]).describe("dates as ISO text (YYYY-MM-DD), booleans as integer 0/1"),
  required: z.boolean().optional(),
});
const condition = z.object({
  column: z.string(),
  op: z.enum(["=", "!=", "<", "<=", ">", ">=", "like", "in", "is_null", "not_null"]),
  value: z.union([scalar, z.array(scalar)]).optional().describe('array for "in"; omit for is_null / not_null'),
});
type Condition = z.infer<typeof condition>;

function whereClause(table: string, where: Condition[]): { sql: string; params: SQLInputValue[] } {
  checkColumns(table, where.map((c) => c.column), { writable: false });
  const parts: string[] = [];
  const params: SQLInputValue[] = [];
  for (const c of where) {
    const col = quote(c.column);
    if (c.op === "is_null" || c.op === "not_null") {
      parts.push(`${col} IS ${c.op === "is_null" ? "" : "NOT "}NULL`);
    } else if (c.op === "in") {
      if (!Array.isArray(c.value) || c.value.length === 0) throw new UserError(`"in" needs a non-empty array value.`);
      parts.push(`${col} IN (${c.value.map(() => "?").join(", ")})`);
      params.push(...c.value.map(bind));
    } else {
      if (c.value === undefined || Array.isArray(c.value)) throw new UserError(`"${c.op}" needs a single value.`);
      parts.push(`${col} ${c.op === "like" ? "LIKE" : c.op} ?`);
      params.push(bind(c.value));
    }
  }
  return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", params };
}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

// The write is already committed when the dump fails, so report it on stderr
// instead of failing the call (the model would retry and write twice).
function dumpAfterWrite(): void {
  if (!DUMP_PATH) return;
  try {
    writeDump(db, DUMP_PATH);
  } catch (e) {
    console.error(`db server: could not write ${DUMP_PATH}: ${(e as Error).message}`);
  }
}

// Expected problems (unknown table, bad column, constraint violations) go back to
// the model as tool errors it can fix; anything else is a bug and is rethrown.
function tool<A>(fn: (args: A) => unknown, { writes = false } = {}) {
  return async (args: A) => {
    try {
      const value = fn(args);
      if (writes) dumpAfterWrite();
      return result(value);
    } catch (e) {
      const known = e instanceof UserError || (e as { code?: string }).code === "ERR_SQLITE_ERROR";
      if (!known) throw e;
      return { content: [{ type: "text" as const, text: `Error: ${(e as Error).message}` }], isError: true };
    }
  };
}

const INSTRUCTIONS = `Private tables for structured records you keep for the user. Only you can see your tables.

Table or memory file?
- Table: many records with the same fields, changed one at a time, that need filtering, sorting or counting (tasks, job applications, measurements, expenses, contacts).
- Memory markdown: facts and narrative read as a whole (profile, situation, decisions and their reasons, journal). Strategy and context stay in markdown, which can point to a table ("applications are in the applications table").

The user approves every table structure. Before create_table or add_column:
1. Call list_tables. Extend an existing table rather than creating a near-duplicate.
2. Propose the structure in your reply: table name, one-sentence description, and every column with its type, whether it is required, and its allowed values when they are fixed. Then stop and wait for the user.
3. Create or change the table only after the user explicitly approves that structure, with the changes they ask for. Never propose and create in the same turn, even if your role says you keep such a table.

Designing a table:
- Few columns. More can be added later with add_column (approved the same way).
- Names: lowercase letters, digits and _, plural nouns for tables (tasks, applications).
- Dates as text YYYY-MM-DD (with time: ISO 8601), yes/no as integer 0/1, money as real with the currency in the column name or description.
- Columns with a fixed set of values (status, priority): put the allowed values in the table description, e.g. "status: todo | doing | done".
- id, created_at, updated_at and created_by are added automatically.`;

const server = new McpServer({ name: "expert-chat-db", version: "1.0.0" }, { instructions: INSTRUCTIONS });

server.registerTool(
  "list_tables",
  {
    description:
      "List your tables with their description, columns and row count. Your tables are private: other experts can't see them.",
    inputSchema: {},
  },
  tool(() =>
    ownTables().map((name) => {
      const meta = db.prepare("SELECT description FROM _tables WHERE owner = ? AND name = ?").get(EXPERT, name) as { description: string };
      const { n } = db.prepare(`SELECT count(*) AS n FROM ${physical(name)}`).get() as { n: number };
      return {
        name,
        description: meta.description,
        columns: columnsOf(name).map((c) => ({ name: c.name, type: c.type.toLowerCase(), required: c.notnull === 1 })),
        rows: n,
      };
    }),
  ),
);

server.registerTool(
  "create_table",
  {
    description:
      "Create a table for structured records you keep for the user (tasks, contacts, measurements…). Only after the user explicitly approved this exact structure, which you proposed in an earlier turn (name, description, columns with type, required, allowed values). Never in the same turn as the proposal. id, created_at, updated_at and created_by are added automatically.",
    inputSchema: {
      name: z.string().regex(NAME).describe("lowercase letters, digits, _ (e.g. tasks)"),
      description: z.string().min(1).describe("what the table holds, one sentence"),
      columns: z.array(columnDef).min(1),
    },
  },
  tool(({ name, description, columns }: { name: string; description: string; columns: z.infer<typeof columnDef>[] }) => {
    if (ownTables().includes(name)) throw new UserError(`Table "${name}" already exists.`);
    const names = columns.map((c) => c.name);
    const clash = names.find((n) => AUTO_COLUMNS.includes(n));
    if (clash) throw new UserError(`"${clash}" is added automatically; leave it out.`);
    if (new Set(names).size !== names.length) throw new UserError("Column names must be unique.");
    const defs = columns.map((c) => `${quote(c.name)} ${TYPES[c.type]}${c.required ? " NOT NULL" : ""}`);
    db.exec("BEGIN");
    try {
      db.exec(`CREATE TABLE ${physical(name)} (
        id INTEGER PRIMARY KEY,
        ${defs.join(",\n        ")},
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        created_by TEXT NOT NULL
      ) STRICT`);
      db.prepare("INSERT INTO _tables (owner, name, description, created_at) VALUES (?, ?, ?, ?)").run(EXPERT, name, description, now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { created: name };
  }, { writes: true }),
);

server.registerTool(
  "add_column",
  {
    description:
      "Add an optional column to one of your tables; existing rows get null. Only after the user explicitly approved the column (name, type, allowed values), proposed in an earlier turn.",
    inputSchema: {
      table: z.string(),
      column: columnDef.omit({ required: true }),
      description: z
        .string()
        .min(1)
        .optional()
        .describe("new table description, when it should mention the column (e.g. its allowed values)"),
    },
  },
  tool(({ table, column, description }: { table: string; column: { name: string; type: keyof typeof TYPES }; description?: string }) => {
    requireTable(table);
    if (AUTO_COLUMNS.includes(column.name) || columnsOf(table).some((c) => c.name === column.name)) {
      throw new UserError(`Column "${column.name}" already exists.`);
    }
    db.exec("BEGIN");
    try {
      db.exec(`ALTER TABLE ${physical(table)} ADD COLUMN ${quote(column.name)} ${TYPES[column.type]}`);
      if (description) {
        db.prepare("UPDATE _tables SET description = ? WHERE owner = ? AND name = ?").run(description, EXPERT, table);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { added: column.name, ...(description ? { description } : {}) };
  }, { writes: true }),
);

server.registerTool(
  "insert",
  {
    description: "Insert rows into one of your tables. Returns the new ids.",
    inputSchema: { table: z.string(), rows: z.array(z.record(z.string(), scalar)).min(1).max(100) },
  },
  tool(({ table, rows }: { table: string; rows: Record<string, Scalar>[] }) => {
    requireTable(table);
    checkColumns(table, [...new Set(rows.flatMap(Object.keys))], { writable: true });
    const ids: number[] = [];
    db.exec("BEGIN");
    try {
      for (const row of rows) {
        const cols = [...Object.keys(row), "created_at", "updated_at", "created_by"];
        const ts = now();
        const values = [...Object.values(row).map(bind), ts, ts, EXPERT];
        const r = db
          .prepare(`INSERT INTO ${physical(table)} (${cols.map(quote).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
          .run(...values);
        ids.push(Number(r.lastInsertRowid));
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { inserted: ids };
  }, { writes: true }),
);

server.registerTool(
  "query",
  {
    description: `Read rows from one of your tables. Conditions are ANDed. Default limit 100, max ${MAX_ROWS}. Rows come without created_at, updated_at and created_by unless include_meta is true. When more rows match than were returned, the result has next_offset: pass it as offset to get the next page.`,
    inputSchema: {
      table: z.string(),
      where: z.array(condition).optional(),
      include_meta: z.boolean().optional().describe("also return created_at, updated_at, created_by"),
      order_by: z.array(z.object({ column: z.string(), desc: z.boolean().optional() })).optional(),
      limit: z.number().int().min(1).max(MAX_ROWS).optional(),
      offset: z.number().int().min(0).optional(),
    },
  },
  tool(({ table, where = [], include_meta = false, order_by = [], limit = 100, offset = 0 }: {
    table: string;
    where?: Condition[];
    include_meta?: boolean;
    order_by?: { column: string; desc?: boolean }[];
    limit?: number;
    offset?: number;
  }) => {
    requireTable(table);
    const w = whereClause(table, where);
    checkColumns(table, order_by.map((o) => o.column), { writable: false });
    const order = order_by.length
      ? ` ORDER BY ${order_by.map((o) => `${quote(o.column)}${o.desc ? " DESC" : ""}`).join(", ")}`
      : " ORDER BY id";
    const { n } = db.prepare(`SELECT count(*) AS n FROM ${physical(table)}${w.sql}`).get(...w.params) as { n: number };
    const meta = AUTO_COLUMNS.filter((c) => c !== "id");
    const columns = include_meta ? "*" : columnsOf(table).map((c) => c.name).filter((c) => !meta.includes(c)).map(quote).join(", ");
    const rows = db.prepare(`SELECT ${columns} FROM ${physical(table)}${w.sql}${order} LIMIT ? OFFSET ?`).all(...w.params, limit, offset);
    const next = offset + rows.length;
    return { total: n, rows, ...(next < n ? { next_offset: next } : {}) };
  }),
);

server.registerTool(
  "update",
  {
    description: "Update rows matching where (required; e.g. id = 3) in one of your tables. Returns how many changed.",
    inputSchema: { table: z.string(), where: z.array(condition).min(1), set: z.record(z.string(), scalar) },
  },
  tool(({ table, where, set }: { table: string; where: Condition[]; set: Record<string, Scalar> }) => {
    requireTable(table);
    const keys = Object.keys(set);
    if (keys.length === 0) throw new UserError("set is empty.");
    checkColumns(table, keys, { writable: true });
    const w = whereClause(table, where);
    const assignments = [...keys.map((k) => `${quote(k)} = ?`), "updated_at = ?"].join(", ");
    const r = db
      .prepare(`UPDATE ${physical(table)} SET ${assignments}${w.sql}`)
      .run(...keys.map((k) => bind(set[k])), now(), ...w.params);
    return { updated: Number(r.changes) };
  }, { writes: true }),
);

server.registerTool(
  "delete",
  {
    description: "Delete rows matching where (required; e.g. id = 3) from one of your tables. Returns how many were deleted.",
    inputSchema: { table: z.string(), where: z.array(condition).min(1) },
  },
  tool(({ table, where }: { table: string; where: Condition[] }) => {
    requireTable(table);
    const w = whereClause(table, where);
    const r = db.prepare(`DELETE FROM ${physical(table)}${w.sql}`).run(...w.params);
    return { deleted: Number(r.changes) };
  }, { writes: true }),
);

await server.connect(new StdioServerTransport());
