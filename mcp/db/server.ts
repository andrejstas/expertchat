// Built-in "db" MCP server: structured tables an expert owns, in one SQLite file.
// The app spawns one process per expert turn (lib/mcp.ts) with the caller's id in
// EXPERT_CHAT_EXPERT_ID, so ownership and access are enforced here, not by the model.
// An owner can open a table to the other experts: "read", or "insert" (read, add
// rows, change or delete only the rows they added). They address it as owner.table.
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
const EXPERT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
if (!EXPERT_ID.test(EXPERT) || !DB_PATH) {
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
// "access" came after the first databases (and dumps) existed, so it's added here.
db.exec("BEGIN IMMEDIATE");
try {
  const registryColumns = db.prepare("PRAGMA table_info(_tables)").all() as { name: string }[];
  if (!registryColumns.some((c) => c.name === "access")) {
    db.exec("ALTER TABLE _tables ADD COLUMN access TEXT NOT NULL DEFAULT 'none'");
  }
  db.exec("COMMIT");
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}

const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const AUTO_COLUMNS = ["id", "created_at", "updated_at", "created_by"];
const TYPES = { text: "TEXT", integer: "INTEGER", real: "REAL" } as const;
const MAX_ROWS = 500;
const ACCESS = ["none", "read", "insert"] as const;
type Access = (typeof ACCESS)[number];

type Scalar = string | number | boolean | null;

const quote = (ident: string) => `"${ident.replace(/"/g, '""')}"`;
const now = () => new Date().toISOString();
const bind = (v: Scalar): SQLInputValue => (typeof v === "boolean" ? (v ? 1 : 0) : v);

class UserError extends Error {}

function ownTables(): string[] {
  return (db.prepare("SELECT name FROM _tables WHERE owner = ? ORDER BY name").all(EXPERT) as { name: string }[])
    .map((r) => r.name);
}

interface Shared { owner: string; name: string; description: string; access: Access }

function sharedTables(): Shared[] {
  return db
    .prepare("SELECT owner, name, description, access FROM _tables WHERE owner != ? AND access != 'none' ORDER BY owner, name")
    .all(EXPERT) as unknown as Shared[];
}

interface Table {
  owner: string;
  name: string;
  own: boolean;
  access: Access;
  label: string; // how the caller names it: "tasks" or "organizer.tasks"
  sql: string; // quoted physical name
}

// "tasks" is the caller's own table, "organizer.tasks" another expert's.
// need: "read" (query), "insert" (insert/update/delete), "own" (structure, access).
function resolve(ref: string, need: "read" | "insert" | "own"): Table {
  const dot = ref.indexOf(".");
  const owner = dot === -1 ? EXPERT : ref.slice(0, dot);
  const name = dot === -1 ? ref : ref.slice(dot + 1);
  const own = owner === EXPERT;
  const row = EXPERT_ID.test(owner) && NAME.test(name)
    ? (db.prepare("SELECT access FROM _tables WHERE owner = ? AND name = ?").get(owner, name) as { access: Access } | undefined)
    : undefined;
  if (!row || (!own && row.access === "none")) {
    const mine = ownTables();
    const shared = sharedTables().map((t) => `${t.owner}.${t.name}`);
    throw new UserError(
      `No table "${ref}". Your tables: ${mine.length ? mine.join(", ") : "none yet"}.` +
        (shared.length ? ` Shared with you: ${shared.join(", ")}.` : ""),
    );
  }
  if (!own && need === "own") {
    throw new UserError(`"${ref}" belongs to ${owner}: only ${owner} can change its structure or access.`);
  }
  if (!own && need === "insert" && row.access !== "insert") throw new UserError(`"${ref}" is read-only for you.`);
  return { owner, name, own, access: row.access, label: own ? name : `${owner}.${name}`, sql: quote(`${owner}__${name}`) };
}

interface ColumnInfo { name: string; type: string; notnull: number }

function columnsOf(t: Table): ColumnInfo[] {
  return db.prepare(`PRAGMA table_info(${t.sql})`).all() as unknown as ColumnInfo[];
}

function checkColumns(t: Table, names: string[], { writable }: { writable: boolean }): void {
  const known = columnsOf(t).map((c) => c.name);
  for (const n of names) {
    if (!known.includes(n)) throw new UserError(`Table "${t.label}" has no column "${n}". Columns: ${known.join(", ")}.`);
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

// forChange: on another expert's table, update/delete reach only the caller's own rows.
function whereClause(t: Table, where: Condition[], { forChange = false } = {}): { sql: string; params: SQLInputValue[] } {
  checkColumns(t, where.map((c) => c.column), { writable: false });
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
  if (forChange && !t.own) {
    parts.push("created_by = ?");
    params.push(EXPERT);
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

const INSTRUCTIONS = `Tables for structured records you keep for the user. Your tables are private unless you share them. Tables other experts share with you are listed at the end and named owner.table (e.g. organizer.tasks).

Table or memory file?
- Table: many records with the same fields, changed one at a time, that need filtering, sorting or counting (tasks, job applications, measurements, expenses, contacts).
- Memory markdown: facts and narrative read as a whole (profile, situation, decisions and their reasons, journal). Strategy and context stay in markdown, which can point to a table ("applications are in the applications table").

Another expert's shared table:
- When a record fits it (e.g. a task for the user and a shared tasks table allows insert), add it there instead of keeping your own copy. Use the values its description allows, and tell the user what you added and where.
- You can change or delete only the rows you added; the owner manages the rest.

The user approves every table structure. Before create_table or add_column:
1. Call list_tables. Extend an existing table rather than creating a near-duplicate.
2. Propose the structure in your reply: table name, one-sentence description, and every column with its type, whether it is required, and its allowed values when they are fixed. Then stop and wait for the user.
3. Create or change the table only after the user explicitly approves that structure, with the changes they ask for. Never propose and create in the same turn, even if your role says you keep such a table.
Share a table (set_access) only when the user asked for that access or approved your proposal of it.

Designing a table:
- Few columns. More can be added later with add_column (approved the same way).
- Names: lowercase letters, digits and _, plural nouns for tables (tasks, applications).
- Dates as text YYYY-MM-DD (with time: ISO 8601), yes/no as integer 0/1, money as real with the currency in the column name or description.
- Columns with a fixed set of values (status, priority): put the allowed values in the table description, e.g. "status: todo | doing | done".
- id, created_at, updated_at and created_by are added automatically.`;

function instructions(): string {
  const shared = sharedTables().map(
    (t) => `- ${t.owner}.${t.name} (${t.access === "insert" ? "read and add rows" : "read only"}): ${t.description}`,
  );
  return `${INSTRUCTIONS}\n\nShared with you by other experts:\n${shared.length ? shared.join("\n") : "none"}`;
}

const server = new McpServer({ name: "expert-chat-db", version: "1.0.0" }, { instructions: instructions() });

function describe(t: Table, meta: Record<string, unknown>) {
  const { n } = db.prepare(`SELECT count(*) AS n FROM ${t.sql}`).get() as { n: number };
  return {
    name: t.label,
    ...meta,
    columns: columnsOf(t).map((c) => ({ name: c.name, type: c.type.toLowerCase(), required: c.notnull === 1 })),
    rows: n,
  };
}

server.registerTool(
  "list_tables",
  {
    description:
      "List your tables and the tables other experts share with you (named owner.table), with description, columns and row count. others_can: what other experts may do with your table; you_can: what you may do with a shared one.",
    inputSchema: {},
  },
  tool(() => [
    ...ownTables().map((name) => {
      const meta = db.prepare("SELECT description, access FROM _tables WHERE owner = ? AND name = ?").get(EXPERT, name) as unknown as Shared;
      return describe(resolve(name, "read"), { description: meta.description, others_can: meta.access });
    }),
    ...sharedTables().map((s) =>
      describe(resolve(`${s.owner}.${s.name}`, "read"), { owner: s.owner, description: s.description, you_can: s.access }),
    ),
  ]),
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
      db.exec(`CREATE TABLE ${quote(`${EXPERT}__${name}`)} (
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
    const t = resolve(table, "own");
    if (AUTO_COLUMNS.includes(column.name) || columnsOf(t).some((c) => c.name === column.name)) {
      throw new UserError(`Column "${column.name}" already exists.`);
    }
    db.exec("BEGIN");
    try {
      db.exec(`ALTER TABLE ${t.sql} ADD COLUMN ${quote(column.name)} ${TYPES[column.type]}`);
      if (description) {
        db.prepare("UPDATE _tables SET description = ? WHERE owner = ? AND name = ?").run(description, EXPERT, t.name);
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
    description: "Insert rows into your table, or a shared one that allows insert (owner.table). Returns the new ids.",
    inputSchema: { table: z.string(), rows: z.array(z.record(z.string(), scalar)).min(1).max(100) },
  },
  tool(({ table, rows }: { table: string; rows: Record<string, Scalar>[] }) => {
    const t = resolve(table, "insert");
    checkColumns(t, [...new Set(rows.flatMap(Object.keys))], { writable: true });
    const ids: number[] = [];
    db.exec("BEGIN");
    try {
      for (const row of rows) {
        const cols = [...Object.keys(row), "created_at", "updated_at", "created_by"];
        const ts = now();
        const values = [...Object.values(row).map(bind), ts, ts, EXPERT];
        const r = db
          .prepare(`INSERT INTO ${t.sql} (${cols.map(quote).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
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
    description: `Read rows from your table or a shared one (owner.table). Conditions are ANDed. Default limit 100, max ${MAX_ROWS}. Rows come without created_at, updated_at and created_by unless include_meta is true. When more rows match than were returned, the result has next_offset: pass it as offset to get the next page.`,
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
    const t = resolve(table, "read");
    const w = whereClause(t, where);
    checkColumns(t, order_by.map((o) => o.column), { writable: false });
    const order = order_by.length
      ? ` ORDER BY ${order_by.map((o) => `${quote(o.column)}${o.desc ? " DESC" : ""}`).join(", ")}`
      : " ORDER BY id";
    const { n } = db.prepare(`SELECT count(*) AS n FROM ${t.sql}${w.sql}`).get(...w.params) as { n: number };
    const meta = AUTO_COLUMNS.filter((c) => c !== "id");
    const columns = include_meta ? "*" : columnsOf(t).map((c) => c.name).filter((c) => !meta.includes(c)).map(quote).join(", ");
    const rows = db.prepare(`SELECT ${columns} FROM ${t.sql}${w.sql}${order} LIMIT ? OFFSET ?`).all(...w.params, limit, offset);
    const next = offset + rows.length;
    return { total: n, rows, ...(next < n ? { next_offset: next } : {}) };
  }),
);

server.registerTool(
  "update",
  {
    description: "Update rows matching where (required; e.g. id = 3) in your table, or in a shared one that allows insert, where only rows you added change. Returns how many changed.",
    inputSchema: { table: z.string(), where: z.array(condition).min(1), set: z.record(z.string(), scalar) },
  },
  tool(({ table, where, set }: { table: string; where: Condition[]; set: Record<string, Scalar> }) => {
    const t = resolve(table, "insert");
    const keys = Object.keys(set);
    if (keys.length === 0) throw new UserError("set is empty.");
    checkColumns(t, keys, { writable: true });
    const w = whereClause(t, where, { forChange: true });
    const assignments = [...keys.map((k) => `${quote(k)} = ?`), "updated_at = ?"].join(", ");
    const r = db
      .prepare(`UPDATE ${t.sql} SET ${assignments}${w.sql}`)
      .run(...keys.map((k) => bind(set[k])), now(), ...w.params);
    return { updated: Number(r.changes) };
  }, { writes: true }),
);

server.registerTool(
  "delete",
  {
    description: "Delete rows matching where (required; e.g. id = 3) from your table, or from a shared one that allows insert, where only rows you added go. Returns how many were deleted.",
    inputSchema: { table: z.string(), where: z.array(condition).min(1) },
  },
  tool(({ table, where }: { table: string; where: Condition[] }) => {
    const t = resolve(table, "insert");
    const w = whereClause(t, where, { forChange: true });
    const r = db.prepare(`DELETE FROM ${t.sql}${w.sql}`).run(...w.params);
    return { deleted: Number(r.changes) };
  }, { writes: true }),
);

server.registerTool(
  "set_access",
  {
    description:
      "Set what other experts may do with one of your tables: none (private, the default), read (query it), insert (query, add rows, and change or delete only the rows they added). Only when the user asked for that access or approved your proposal of it.",
    inputSchema: { table: z.string(), access: z.enum(ACCESS) },
  },
  tool(({ table, access }: { table: string; access: Access }) => {
    const t = resolve(table, "own");
    db.prepare("UPDATE _tables SET access = ? WHERE owner = ? AND name = ?").run(access, EXPERT, t.name);
    return { table: t.name, others_can: access };
  }, { writes: true }),
);

await server.connect(new StdioServerTransport());
