// Rules of the built-in db server: ownership, no raw SQL, typing, paging.
// Runs the real server over stdio as two experts against a throwaway database.
// Usage: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "server.ts");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "expert-chat-db-test-"));
const DB = path.join(TMP, "db.sqlite");

async function as(expert) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings", SERVER],
    env: { EXPERT_CHAT_EXPERT_ID: expert, EXPERT_CHAT_DB_PATH: DB, PATH: process.env.PATH },
    stderr: "inherit",
  }));
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args });
    const text = r.content?.[0]?.text ?? "";
    return { ok: !r.isError, text, data: r.isError ? null : JSON.parse(text) };
  };
  return { c, call };
}
test("db server rules", async (t) => {
const check = (label, cond, detail = "") => t.test(label, () => assert.ok(cond, detail));
try {

const org = await as("organizer");
const jh = await as("job-hunter");
const tools = (await org.c.listTools()).tools.map((t) => t.name);
await check("tools listed", tools.join(",") === "list_tables,create_table,add_column,insert,query,update,delete,set_access", tools.join(","));

let r = await org.call("create_table", { name: "tasks", description: "Things to do", columns: [
  { name: "title", type: "text", required: true }, { name: "status", type: "text" }, { name: "due", type: "text" }, { name: "priority", type: "integer" } ] });
await check("organizer creates tasks", r.ok, r.text);
r = await org.call("create_table", { name: "tasks", description: "x", columns: [{ name: "a", type: "text" }] });
await check("duplicate table refused", !r.ok && /already exists/.test(r.text), r.text);
r = await org.call("create_table", { name: "bad", description: "x", columns: [{ name: "id", type: "text" }] });
await check("auto column name refused", !r.ok, r.text);
r = await org.call("create_table", { name: 'x"; DROP TABLE _tables; --', description: "x", columns: [{ name: "a", type: "text" }] });
await check("injection in table name refused (schema)", !r.ok, r.text);

r = await org.call("insert", { table: "tasks", rows: [
  { title: "Send CV to Phantom", status: "todo", due: "2026-12-11", priority: 1 },
  { title: "Book dentist", status: "todo", priority: true },
  { title: "Pay rent", status: "done", due: "2026-12-01" } ] });
await check("insert 3 rows (boolean → 1)", r.ok && r.data.inserted.length === 3, r.text);
r = await org.call("insert", { table: "tasks", rows: [{ status: "todo" }] });
await check("missing required column refused", !r.ok && /NOT NULL/i.test(r.text), r.text);
r = await org.call("insert", { table: "tasks", rows: [{ title: "x", priority: "high" }] });
await check("wrong type refused (STRICT)", !r.ok, r.text);
r = await org.call("insert", { table: "tasks", rows: [{ title: "x", created_by: "job-hunter" }] });
await check("created_by cannot be forged", !r.ok && /automatically/.test(r.text), r.text);
r = await org.call("insert", { table: "tasks", rows: [{ title: "x", 'status" = 1; --': "y" }] });
await check("injection in column name refused", !r.ok && /no column/.test(r.text), r.text);

r = await org.call("query", { table: "tasks", where: [{ column: "status", op: "!=", value: "done" }], order_by: [{ column: "priority", desc: true }], include_meta: true });
await check("query with where + order + meta", r.ok && r.data.total === 2 && r.data.rows[0].created_by === "organizer", r.text);
r = await org.call("query", { table: "tasks" });
await check("meta columns omitted by default, id kept", r.ok && r.data.rows.every((x) => "id" in x && "title" in x && !("created_at" in x) && !("updated_at" in x) && !("created_by" in x)), r.text);
await check("compact JSON", !r.text.includes("\n"), r.text.slice(0, 80));
r = await org.call("query", { table: "tasks", where: [{ column: "title", op: "=", value: "x' OR '1'='1" }] });
await check("injection in value is just a value", r.ok && r.data.total === 0, r.text);
r = await org.call("query", { table: "tasks", where: [{ column: "status", op: "in", value: ["todo", "done"] }], limit: 2 });
await check("in + limit", r.ok && r.data.total === 3 && r.data.rows.length === 2, r.text);
await check("next_offset on a partial page", r.data?.next_offset === 2, r.text);
r = await org.call("query", { table: "tasks", where: [{ column: "status", op: "in", value: ["todo", "done"] }], limit: 2, offset: 2 });
await check("last page: 1 row, no next_offset", r.ok && r.data.rows.length === 1 && !("next_offset" in r.data), r.text);
r = await org.call("query", { table: "tasks", offset: 10 });
await check("offset past the end: empty, no next_offset", r.ok && r.data.rows.length === 0 && !("next_offset" in r.data), r.text);
r = await org.call("query", { table: "tasks", where: [{ column: "due", op: "is_null" }] });
await check("is_null", r.ok && r.data.total === 1, r.text);
r = await org.call("query", { table: "tasks", order_by: [{ column: "title; DROP TABLE x" }] });
await check("injection in order_by refused", !r.ok, r.text);

r = await org.call("update", { table: "tasks", where: [{ column: "id", op: "=", value: 2 }], set: { status: "done" } });
await check("update by id", r.ok && r.data.updated === 1, r.text);
r = await org.call("update", { table: "tasks", where: [], set: { status: "done" } });
await check("update without where refused", !r.ok, r.text);
r = await org.call("add_column", { table: "tasks", column: { name: "notes", type: "text" } });
await check("add_column", r.ok, r.text);
r = await org.call("add_column", { table: "tasks", column: { name: "prio", type: "text" }, description: "Tasks. prio: high | low" });
r = await org.call("list_tables");
await check("add_column updates description", r.ok && r.data[0].description === "Tasks. prio: high | low", r.text);
r = await org.call("delete", { table: "tasks", where: [{ column: "status", op: "=", value: "done" }] });
await check("delete matching", r.ok && r.data.deleted === 2, r.text);

r = await jh.call("list_tables");
await check("job-hunter sees no tables", r.ok && r.data.length === 0, r.text);
for (const [name, args] of [["query", { table: "tasks" }], ["insert", { table: "tasks", rows: [{ title: "sneaky" }] }],
  ["update", { table: "tasks", where: [{ column: "id", op: "=", value: 1 }], set: { title: "hacked" } }],
  ["delete", { table: "tasks", where: [{ column: "id", op: "=", value: 1 }] }], ["add_column", { table: "tasks", column: { name: "z", type: "text" } }],
  ["query", { table: "organizer__tasks" }], ["query", { table: "_tables" }]]) {
  r = await jh.call(name, args);
  await check(`job-hunter ${name} ${args.table} refused`, !r.ok && /No table/.test(r.text), r.text);
}
r = await jh.call("create_table", { name: "tasks", description: "My own tasks", columns: [{ name: "title", type: "text" }] });
await check("job-hunter can have its own tasks table", r.ok, r.text);
r = await org.call("query", { table: "tasks" });
await check("organizer's data untouched", r.ok && r.data.total === 1 && r.data.rows[0].title === "Send CV to Phantom" && "notes" in r.data.rows[0], r.text);
r = await org.call("list_tables");
await check("organizer list_tables", r.ok && r.data.length === 1 && r.data[0].rows === 1, r.text);
await org.c.close(); await jh.c.close();
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
});
