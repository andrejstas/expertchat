// The tasks tool: experts list, add and change tasks; created_by comes from the environment,
// nothing deletes, done_at follows the status, and every write lands in db.sql.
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
const MAIL_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "mail", "server.ts");

test("tasks", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expert-chat-tasks-test-"));
  const db = path.join(tmp, "db.sqlite");
  const dump = path.join(tmp, "db.sql");
  const experts = path.join(tmp, "experts");
  fs.mkdirSync(experts);
  const open = [];
  const as = async (expert, { server = SERVER, dbPath = db, dumpPath = dump } = {}) => {
    const c = new Client({ name: "test", version: "1" });
    await c.connect(new StdioClientTransport({
      command: process.execPath,
      args: ["--no-warnings", server],
      env: { EXPERT_CHAT_EXPERT_ID: expert, EXPERT_CHAT_DB_PATH: dbPath, EXPERT_CHAT_DB_DUMP_PATH: dumpPath, EXPERT_CHAT_EXPERTS_DIR: experts, PATH: process.env.PATH },
      stderr: "inherit",
    }));
    open.push(c);
    const call = async (name, args = {}) => {
      const r = await c.callTool({ name, arguments: args });
      const text = r.content?.[0]?.text ?? "";
      return { ok: !r.isError, text, data: r.isError ? null : JSON.parse(text) };
    };
    return { c, call };
  };
  const check = (label, cond, detail = "") => t.test(label, () => assert.ok(cond, detail));
  try {
    const org = await as("organizer");
    const tools = (await org.c.listTools()).tools.map((x) => x.name);
    await check("list, add, update: no tool deletes", tools.join(",") === "list_tasks,add_task,update_task", tools.join(","));

    let r = await org.call("add_task", { title: "  Zavolať   do banky ", due_date: "2026-12-15", priority: "high", estimate_min: 15 });
    await check("add: title tidied, defaults, created_by from the environment", r.ok && r.data.added.id === 1 && r.data.added.title === "Zavolať do banky"
      && r.data.added.status === "todo" && r.data.added.created_by === "organizer" && !("notes" in r.data.added), r.text);
    const jh = await as("job-hunter");
    r = await jh.call("add_task", { title: "Poslať CV", notes: "Phantom" });
    await check("another expert adds: medium by default, its own created_by", r.ok && r.data.added.priority === "medium" && r.data.added.created_by === "job-hunter", r.text);
    await jh.call("add_task", { title: "Bez termínu, vysoká", priority: "high" });
    await jh.call("add_task", { title: "Skorší termín", due_date: "2026-12-11", priority: "low" });

    r = await org.call("add_task", { title: "x", due_date: "2026-02-30" });
    await check("an impossible date is refused", !r.ok && /YYYY-MM-DD/.test(r.text), r.text);
    r = await org.call("add_task", { title: "x", priority: "urgent" });
    await check("an unknown priority is refused", !r.ok, r.text);
    r = await org.call("add_task", { title: "x", created_by: "user" });
    await check("created_by can't be given", r.ok && r.data.added.created_by === "organizer", r.text);
    await org.call("update_task", { id: r.data.added.id, status: "cancelled" });

    r = await org.call("list_tasks");
    await check("open tasks: by due date, none last, then priority", r.ok && JSON.stringify(r.data.tasks.map((x) => x.title))
      === JSON.stringify(["Skorší termín", "Zavolať do banky", "Bez termínu, vysoká", "Poslať CV"]), r.text);

    r = await org.call("update_task", { id: 1, status: "done" });
    await check("done: done_at set, change reported", r.ok && r.data.updated.done_at && JSON.stringify(r.data.changed) === '{"status":["todo","done"]}', r.text);
    r = await org.call("update_task", { id: 1, status: "doing", due_date: null });
    await check("reopened: done_at cleared, due date removed", r.ok && !("done_at" in r.data.updated) && !("due_date" in r.data.updated)
      && JSON.stringify(r.data.changed) === '{"status":["done","doing"],"due_date":["2026-12-15",null]}', r.text);
    r = await org.call("update_task", { id: 1, status: "doing" });
    await check("no change, nothing reported", r.ok && JSON.stringify(r.data.changed) === "{}", r.text);
    r = await jh.call("update_task", { id: 1, title: "Zavolať do banky (hypotéka)" });
    await check("any expert may change any task", r.ok && r.data.updated.title === "Zavolať do banky (hypotéka)", r.text);
    r = await org.call("update_task", { id: 99, status: "done" });
    await check("unknown task", !r.ok && /No task 99/.test(r.text), r.text);

    r = await org.call("list_tasks", { show: "closed" });
    await check("closed: the cancelled one", r.ok && r.data.total === 1 && r.data.tasks[0].status === "cancelled", r.text);
    r = await org.call("list_tasks", { show: "all", limit: 2 });
    await check("paging", r.ok && r.data.total === 5 && r.data.tasks.length === 2 && r.data.next_offset === 2, r.text);

    const text = fs.readFileSync(dump, "utf-8");
    await check("every write is in db.sql", text.includes("CREATE TABLE _tasks") && text.includes("Zavolať do banky (hypotéka)"), text.slice(0, 300));

    // A machine without db.sqlite: the tasks and mail servers start together and restore it from db.sql.
    const db2 = path.join(tmp, "copy.sqlite");
    const [a, b] = await Promise.all([as("organizer", { dbPath: db2 }), as("organizer", { server: MAIL_SERVER, dbPath: db2 })]);
    r = await a.call("list_tasks", { show: "all" });
    await check("restored from the dump next to the mail server", r.ok && r.data.total === 5, r.text);
    await check("mail server started on the restored file", (await b.call("list_messages", { box: "inbox" })).ok);
    const raw = new DatabaseSync(db2);
    await check("the table keeps its rules", (() => {
      try { raw.prepare("INSERT INTO _tasks (title, status, priority, created_by, created_at, updated_at) VALUES ('x', 'nope', 'low', 'u', 'n', 'n')").run(); return false; }
      catch { return true; }
    })());
    raw.close();
  } finally {
    await Promise.all(open.map((c) => c.close()));
  }
});

test("tasks: a deleted task's id is never given again", async () => {
  const { DatabaseSync: Db } = await import("node:sqlite");
  const { ensureTasksTable, addTask, deleteTask } = await import("./schema.ts");
  const db = new Db(":memory:");
  ensureTasksTable(db);
  addTask(db, "user", { title: "a" });
  const b = addTask(db, "user", { title: "b" });
  deleteTask(db, b.id);
  assert.equal(addTask(db, "user", { title: "c" }).id, b.id + 1);
});
