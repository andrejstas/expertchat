// The mail tool: experts send messages to other experts; only recipients (and the sender, in
// "sent") see them, nobody but the user deletes them, and the app marks them read.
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
const DB_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "db", "server.ts");

test("mailbox", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expert-chat-mailbox-test-"));
  const db = path.join(tmp, "db.sqlite");
  const dump = path.join(tmp, "db.sql");
  const experts = path.join(tmp, "experts");
  fs.mkdirSync(experts);
  fs.writeFileSync(path.join(experts, "organizer.md"), "---\nname: Organizer\ndescription: x\n---\nbody\n");
  fs.writeFileSync(path.join(experts, "job-hunter.md"), "---\nname: \"Job Hunter\"\ndescription: x\n---\nbody\n");
  fs.writeFileSync(path.join(experts, "fire-advisor.md"), "---\nname: FIRE Advisor\ndescription: x\n---\nbody\n");
  fs.writeFileSync(path.join(experts, "README.md"), "not an expert\n");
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
    return { c, call, instructions: c.getInstructions() };
  };
  const check = (label, cond, detail = "") => t.test(label, () => assert.ok(cond, detail));
  try {
    const jh = await as("job-hunter");
    await check("instructions list the other experts with their names",
      /Experts you can write to \(send_message to\):\n- fire-advisor: FIRE Advisor\n- organizer: Organizer$/.test(jh.instructions), jh.instructions);
    const tools = (await jh.c.listTools()).tools.map((x) => x.name);
    await check("only send and list: no tool deletes, edits or marks messages", tools.join(",") === "send_message,list_messages", tools.join(","));

    let r = await jh.call("send_message", { to: ["organizer"], subject: "Pohovor v Prismicu", body: "Pohovor 10. 12. o 14:00.\nPridaj si to." });
    await check("send to one expert", r.ok && r.data.sent === 1, r.text);
    r = await jh.call("send_message", { to: ["organizer", "fire-advisor", "organizer"], subject: "Ponuka", body: "Ponuka 80k." });
    await check("send to several, duplicates dropped", r.ok && JSON.stringify(r.data.to) === '["organizer","fire-advisor"]', r.text);
    r = await jh.call("send_message", { to: ["job-hunter"], subject: "x", body: "x" });
    await check("not to yourself", !r.ok && /yourself/.test(r.text), r.text);
    r = await jh.call("send_message", { to: ["organizer", "nobody"], subject: "x", body: "x" });
    await check("unknown recipient refused, nothing sent", !r.ok && /No expert "nobody"/.test(r.text), r.text);
    r = await jh.call("send_message", { to: ["readme"], subject: "x", body: "x" });
    await check("README.md is not an expert", !r.ok, r.text);

    const org = await as("organizer");
    r = await org.call("list_messages", { box: "inbox" });
    await check("recipient sees both, newest first, unread", r.ok && r.data.total === 2 && r.data.messages[0].subject === "Ponuka"
      && r.data.messages.every((m) => m.read === false && m.from === "job-hunter"), r.text);
    await check("body comes whole, with recipients", r.data?.messages[1].body === "Pohovor 10. 12. o 14:00.\nPridaj si to."
      && JSON.stringify(r.data.messages[0].to) === '["fire-advisor","organizer"]', r.text);
    r = await org.call("list_messages", { box: "sent" });
    await check("recipient's sent box is empty", r.ok && r.data.total === 0, r.text);

    const fire = await as("fire-advisor");
    r = await fire.call("list_messages", { box: "inbox" });
    await check("other recipient sees only its message", r.ok && r.data.total === 1 && r.data.messages[0].subject === "Ponuka", r.text);
    const other = await as("health-advisor");
    r = await other.call("list_messages", { box: "inbox" });
    await check("non-recipient sees nothing", r.ok && r.data.total === 0, r.text);

    // What the app does after the reply that delivered them (lib/mailbox.ts markRead).
    const raw = new DatabaseSync(db);
    raw.prepare("UPDATE _message_recipients SET read_at = ? WHERE recipient = 'organizer'").run(new Date().toISOString());
    raw.close();
    r = await org.call("list_messages", { box: "inbox" });
    await check("read after delivery", r.ok && r.data.messages.every((m) => m.read === true), r.text);
    r = await jh.call("list_messages", { box: "sent" });
    const offer = r.data?.messages.find((m) => m.subject === "Ponuka");
    await check("sender sees who has read it", r.ok && r.data.total === 2
      && JSON.stringify(offer?.to) === '[{"expert":"fire-advisor","read":false},{"expert":"organizer","read":true}]', r.text);

    r = await jh.call("list_messages", { box: "sent", limit: 1 });
    await check("paging", r.ok && r.data.messages.length === 1 && r.data.next_offset === 1, r.text);
    r = await jh.call("send_message", { to: ["organizer"], subject: "", body: "x" });
    await check("subject required", !r.ok, r.text);

    const text = fs.readFileSync(dump, "utf-8");
    await check("messages are in the dump", /INSERT INTO "_messages"/.test(text) && /INSERT INTO "_message_recipients"/.test(text) && /Pridaj si to/.test(text));

    // db.sqlite missing (fresh clone of data/): the db and mail servers start together and
    // both restore from the dump; neither may fail or lose the other's copy.
    const fresh = path.join(tmp, "fresh");
    fs.mkdirSync(fresh);
    fs.copyFileSync(dump, path.join(fresh, "db.sql"));
    const opts = { dbPath: path.join(fresh, "db.sqlite"), dumpPath: path.join(fresh, "db.sql") };
    const [mail2, db2] = await Promise.all([as("organizer", opts), as("organizer", { ...opts, server: DB_SERVER })]);
    r = await mail2.call("list_messages", { box: "inbox" });
    const tables = await db2.call("list_tables");
    await check("restore when both servers start at once", r.ok && r.data.total === 2 && tables.ok
      && fs.readdirSync(fresh).every((f) => !f.includes(".restore-")), r.text + tables.text + fs.readdirSync(fresh).join(","));
  } finally {
    for (const c of open) await c.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
