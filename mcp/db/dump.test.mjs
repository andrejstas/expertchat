// The db server's text dump: written after every write, lossless, and used to
// rebuild the database when db.sqlite is missing.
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
import { dumpSql } from "./dump.ts";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "server.ts");

async function connect(dbPath, dumpPath) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings", SERVER],
    env: { EXPERT_CHAT_EXPERT_ID: "organizer", EXPERT_CHAT_DB_PATH: dbPath, EXPERT_CHAT_DB_DUMP_PATH: dumpPath, PATH: process.env.PATH },
    stderr: "inherit",
  }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name}: ${r.content?.[0]?.text}`);
    return JSON.parse(r.content[0].text);
  };
  return { client, call };
}

const TRICKY = `It's "quoted"; DROP TABLE x; --\nsecond line · ľščťžýáíé 🙂`;

test("db dump", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expert-chat-dump-test-"));
  const dbPath = path.join(tmp, "db.sqlite");
  const dumpPath = path.join(tmp, "db.sql");
  try {
    let s = await connect(dbPath, dumpPath);
    await s.call("create_table", { name: "tasks", description: "Tasks. status: todo | done", columns: [
      { name: "title", type: "text", required: true }, { name: "minutes", type: "integer" }, { name: "score", type: "real" } ] });
    await s.call("insert", { table: "tasks", rows: [
      { title: TRICKY, minutes: 30, score: 1.5 }, { title: "Second", minutes: null, score: 2 }, { title: "Third" } ] });
    await s.call("add_column", { table: "tasks", column: { name: "notes", type: "text" } });
    await s.call("update", { table: "tasks", where: [{ column: "title", op: "=", value: "Second" }], set: { notes: "n" } });
    await s.call("delete", { table: "tasks", where: [{ column: "title", op: "=", value: "Third" }] });
    const before = await s.call("query", { table: "tasks", include_meta: true });
    const tablesBefore = await s.call("list_tables");
    await s.client.close();

    const dump = fs.readFileSync(dumpPath, "utf-8");
    await t.test("dump follows every write", () => {
      assert.match(dump, /CREATE TABLE "organizer__tasks"/);
      assert.match(dump, /"notes" TEXT/, "added column is in the dump");
      assert.equal((dump.match(/INSERT INTO "organizer__tasks"/g) ?? []).length, 2, "deleted row is gone");
    });

    for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) fs.rmSync(f, { force: true });
    s = await connect(dbPath, dumpPath);
    const after = await s.call("query", { table: "tasks", include_meta: true });
    const tablesAfter = await s.call("list_tables");

    await t.test("missing database is rebuilt from the dump", () => {
      assert.ok(fs.existsSync(dbPath));
      assert.deepEqual(after, before);
      assert.deepEqual(tablesAfter, tablesBefore);
      assert.equal(after.rows.find((r) => r.minutes === 30).title, TRICKY, "quotes, newline, diacritics, emoji");
      assert.equal(after.rows.find((r) => r.title === "Second").score, 2);
    });

    await t.test("restored tables are still STRICT", async () => {
      const r = await s.client.callTool({ name: "insert", arguments: { table: "tasks", rows: [{ title: "x", minutes: "lots" }] } });
      assert.ok(r.isError, "text in an integer column must fail");
    });
    await s.client.close();

    await t.test("dump of the restored database is identical", () => {
      const restored = new DatabaseSync(dbPath, { readOnly: true });
      try {
        assert.equal(dumpSql(restored), dump);
      } finally {
        restored.close();
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
