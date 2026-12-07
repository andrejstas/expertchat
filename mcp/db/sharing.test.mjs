// Shared tables: an owner opens a table to other experts (read / insert), they name
// it owner.table, and on it they can change only the rows they added.
// Usage: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "server.ts");

async function as(expert, db) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings", SERVER],
    env: { EXPERT_CHAT_EXPERT_ID: expert, EXPERT_CHAT_DB_PATH: db, PATH: process.env.PATH },
    stderr: "inherit",
  }));
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args });
    const text = r.content?.[0]?.text ?? "";
    return { ok: !r.isError, text, data: r.isError ? null : JSON.parse(text) };
  };
  return { c, call, instructions: c.getInstructions() };
}

const TASKS = "organizer.tasks";
const byTitle = (title) => [{ column: "title", op: "=", value: title }];

test("shared tables", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expert-chat-sharing-test-"));
  const db = path.join(tmp, "db.sqlite");
  const check = (label, cond, detail = "") => t.test(label, () => assert.ok(cond, detail));
  const open = [];
  const login = async (expert) => { const s = await as(expert, db); open.push(s); return s; };
  try {
    const org = await login("organizer");
    let r = await org.call("create_table", { name: "tasks", description: "Tasks. status: todo | done", columns: [
      { name: "title", type: "text", required: true }, { name: "status", type: "text" } ] });
    await check("organizer creates tasks", r.ok, r.text);
    await org.call("insert", { table: "tasks", rows: [{ title: "Organizer's task", status: "todo" }] });

    let fire = await login("fire-advisor");
    r = await fire.call("query", { table: TASKS });
    await check("private by default: no access", !r.ok && /No table "organizer.tasks"/.test(r.text), r.text);
    r = await fire.call("list_tables");
    await check("private by default: not listed", r.ok && r.data.length === 0, r.text);
    await check("private by default: not in instructions", /Shared with you by other experts:\nnone/.test(fire.instructions));

    r = await org.call("list_tables");
    await check("owner sees others_can none", r.ok && r.data[0].others_can === "none", r.text);
    r = await org.call("set_access", { table: "tasks", access: "read" });
    await check("owner sets read", r.ok && r.data.others_can === "read", r.text);

    fire = await login("fire-advisor");
    await check("read: shared table in instructions", /- organizer\.tasks \(read only\): Tasks\. status: todo \| done/.test(fire.instructions), fire.instructions);
    r = await fire.call("query", { table: TASKS });
    await check("read: can query", r.ok && r.data.total === 1, r.text);
    r = await fire.call("list_tables");
    await check("read: listed with owner and you_can", r.ok && r.data[0].name === TASKS && r.data[0].owner === "organizer" && r.data[0].you_can === "read", r.text);
    r = await fire.call("insert", { table: TASKS, rows: [{ title: "x" }] });
    await check("read: insert refused", !r.ok && /read-only/.test(r.text), r.text);
    r = await fire.call("update", { table: TASKS, where: byTitle("Organizer's task"), set: { status: "done" } });
    await check("read: update refused", !r.ok && /read-only/.test(r.text), r.text);

    await org.call("set_access", { table: "tasks", access: "insert" });
    fire = await login("fire-advisor");
    const job = await login("job-hunter");
    await check("insert: instructions say so", /- organizer\.tasks \(read and add rows\)/.test(job.instructions));
    r = await fire.call("insert", { table: TASKS, rows: [{ title: "Fire's task", status: "todo" }] });
    await check("insert: fire-advisor adds a task", r.ok, r.text);
    await job.call("insert", { table: TASKS, rows: [{ title: "Job's task", status: "todo" }] });
    r = await fire.call("insert", { table: TASKS, rows: [{ title: "x", priority: "high" }] });
    await check("insert: unknown column still refused", !r.ok && /no column "priority"/.test(r.text), r.text);
    r = await fire.call("insert", { table: TASKS, rows: [{ status: "todo" }] });
    await check("insert: required column still enforced", !r.ok, r.text);

    r = await fire.call("query", { table: TASKS, include_meta: true });
    const createdBy = Object.fromEntries(r.data.rows.map((row) => [row.title, row.created_by]));
    await check("created_by is the inserting expert", createdBy["Fire's task"] === "fire-advisor" && createdBy["Job's task"] === "job-hunter", JSON.stringify(createdBy));

    r = await fire.call("update", { table: TASKS, where: [{ column: "status", op: "=", value: "todo" }], set: { status: "done" } });
    await check("update reaches only own rows", r.ok && r.data.updated === 1, r.text);
    r = await fire.call("delete", { table: TASKS, where: byTitle("Job's task") });
    await check("can't delete another expert's row", r.ok && r.data.deleted === 0, r.text);
    r = await fire.call("delete", { table: TASKS, where: byTitle("Organizer's task") });
    await check("can't delete the owner's row", r.ok && r.data.deleted === 0, r.text);
    r = await fire.call("delete", { table: TASKS, where: byTitle("Fire's task") });
    await check("can delete own row", r.ok && r.data.deleted === 1, r.text);

    r = await org.call("update", { table: "tasks", where: byTitle("Job's task"), set: { status: "done" } });
    await check("owner can change rows others added", r.ok && r.data.updated === 1, r.text);
    r = await org.call("query", { table: TASKS });
    await check("owner can use owner.table too", r.ok && r.data.total === 2, r.text);

    for (const [name, args] of [
      ["add_column", { table: TASKS, column: { name: "x", type: "text" } }],
      ["set_access", { table: TASKS, access: "none" }],
    ]) {
      r = await fire.call(name, args);
      await check(`${name} on another expert's table refused`, !r.ok && /only organizer can/.test(r.text), r.text);
    }
    for (const bad of ["organizer.tasks; DROP TABLE x", "Organizer.tasks", "organizer__x.tasks", "organizer.", ".tasks", "x.y.z"]) {
      r = await fire.call("query", { table: bad });
      await check(`bad name refused: ${bad}`, !r.ok && /No table/.test(r.text), r.text);
    }
    r = await fire.call("create_table", { name: "tasks", description: "Mine", columns: [{ name: "title", type: "text" }] });
    await check("same table name for another owner is fine", r.ok, r.text);
    r = await fire.call("query", { table: "tasks" });
    await check("plain name means own table", r.ok && r.data.total === 0, r.text);

    await org.call("set_access", { table: "tasks", access: "none" });
    r = await job.call("query", { table: TASKS });
    await check("access none closes it again", !r.ok && /No table/.test(r.text), r.text);
  } finally {
    for (const s of open) await s.c.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("older database without access column", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expert-chat-sharing-test-"));
  const dbPath = path.join(tmp, "db.sqlite");
  try {
    const old = new DatabaseSync(dbPath);
    old.exec(`CREATE TABLE _tables (owner TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (owner, name)) STRICT;
      CREATE TABLE "organizer__tasks" (id INTEGER PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, created_by TEXT NOT NULL) STRICT;
      INSERT INTO _tables VALUES ('organizer', 'tasks', 'Tasks', '2026-12-01T00:00:00Z');`);
    old.close();
    const org = await as("organizer", dbPath);
    const r = await org.call("list_tables");
    await org.c.close();
    await t.test("gets access none and keeps its tables", () => {
      assert.ok(r.ok, r.text);
      assert.equal(r.data[0].others_can, "none");
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
