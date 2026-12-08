// Built-in "mail" MCP server, given to every expert: messages between experts, stored in
// the same SQLite file as the db tool's tables (_messages, _message_recipients). The sender
// comes from EXPERT_CHAT_EXPERT_ID, never from the model. The app delivers unread messages
// with the user's next message and marks them read (lib/mailbox.ts); only the user deletes
// messages, in the app. Self-contained (relative .ts imports): Node runs it directly.
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { openDatabase, restoreFromDump, writeDump } from "../db/dump.ts";
import { MAIL_INSTRUCTIONS } from "./instructions.ts";

const EXPERT = process.env.EXPERT_CHAT_EXPERT_ID ?? "";
const DB_PATH = process.env.EXPERT_CHAT_DB_PATH ?? "";
const DUMP_PATH = process.env.EXPERT_CHAT_DB_DUMP_PATH ?? "";
// Where the experts are defined (<id>.md): the possible recipients.
const EXPERTS_DIR = process.env.EXPERT_CHAT_EXPERTS_DIR ?? "";
const EXPERT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
if (!EXPERT_ID.test(EXPERT) || !DB_PATH || !EXPERTS_DIR) {
  console.error("mail server: EXPERT_CHAT_EXPERT_ID, EXPERT_CHAT_DB_PATH and EXPERT_CHAT_EXPERTS_DIR are required");
  process.exit(1);
}

if (DUMP_PATH && !fs.existsSync(DB_PATH) && fs.existsSync(DUMP_PATH)) {
  restoreFromDump(DB_PATH, DUMP_PATH);
}
const db = openDatabase(DB_PATH);
db.exec("BEGIN IMMEDIATE");
try {
  db.exec(`CREATE TABLE IF NOT EXISTS _messages (
    id INTEGER PRIMARY KEY,
    sender TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT`);
  db.exec(`CREATE TABLE IF NOT EXISTS _message_recipients (
    message_id INTEGER NOT NULL,
    recipient TEXT NOT NULL,
    read_at TEXT,
    PRIMARY KEY (message_id, recipient)
  ) STRICT`);
  db.exec("COMMIT");
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}

const now = () => new Date().toISOString();

class UserError extends Error {}

// The other experts, by id, with the name from their frontmatter.
function otherExperts(): { id: string; name: string }[] {
  if (!EXPERTS_DIR) return [];
  let files: string[];
  try {
    files = fs.readdirSync(EXPERTS_DIR);
  } catch {
    return [];
  }
  return files
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .map((f) => f.slice(0, -3))
    .filter((id) => EXPERT_ID.test(id) && id !== EXPERT)
    .sort()
    .map((id) => {
      const text = fs.readFileSync(path.join(EXPERTS_DIR, `${id}.md`), "utf-8");
      const name = /^name:\s*(.+)$/m.exec(text)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
      return { id, name: name || id };
    });
}
const EXPERTS = otherExperts();

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

// The write is already committed when the dump fails, so report it on stderr instead
// of failing the call (the model would retry and send twice).
function tool<A>(fn: (args: A) => unknown, { writes = false } = {}) {
  return async (args: A) => {
    try {
      const value = fn(args);
      if (writes && DUMP_PATH) {
        try {
          writeDump(db, DUMP_PATH);
        } catch (e) {
          console.error(`mail server: could not write ${DUMP_PATH}: ${(e as Error).message}`);
        }
      }
      return result(value);
    } catch (e) {
      const known = e instanceof UserError || (e as { code?: string }).code === "ERR_SQLITE_ERROR";
      if (!known) throw e;
      return { content: [{ type: "text" as const, text: `Error: ${(e as Error).message}` }], isError: true };
    }
  };
}

const experts = EXPERTS.map((e) => `- ${e.id}: ${e.name}`);
const server = new McpServer(
  { name: "expert-chat-mail", version: "1.0.0" },
  { instructions: `${MAIL_INSTRUCTIONS}\n\nExperts you can write to (send_message to):\n${experts.length ? experts.join("\n") : "none"}` },
);

const MAX_MESSAGES = 100;

interface MessageRow { id: number; sender: string; subject: string; body: string; created_at: string }

function recipientsOf(id: number): { recipient: string; read_at: string | null }[] {
  return db
    .prepare("SELECT recipient, read_at FROM _message_recipients WHERE message_id = ? ORDER BY recipient")
    .all(id) as unknown as { recipient: string; read_at: string | null }[];
}

server.registerTool(
  "send_message",
  {
    description:
      "Send a message to one or more other experts (ids from the list in the instructions). Each gets it with the user's next message in their own chat. Only when the user asked you to send it or approved your draft (recipients, subject, text). Can't be edited or deleted afterwards.",
    inputSchema: {
      to: z.array(z.string()).min(1).max(20).describe("expert ids"),
      subject: z.string().min(1).max(200),
      body: z.string().min(1).max(20000),
    },
  },
  tool(({ to, subject, body }: { to: string[]; subject: string; body: string }) => {
    const recipients = [...new Set(to)];
    if (recipients.includes(EXPERT)) throw new UserError("You can't send a message to yourself.");
    const unknown = recipients.filter((id) => !EXPERTS.some((e) => e.id === id));
    if (unknown.length) {
      throw new UserError(`No expert ${unknown.map((id) => `"${id}"`).join(", ")}. Experts: ${EXPERTS.map((e) => e.id).join(", ") || "none"}.`);
    }
    db.exec("BEGIN");
    try {
      const r = db
        .prepare("INSERT INTO _messages (sender, subject, body, created_at) VALUES (?, ?, ?, ?)")
        .run(EXPERT, subject.trim(), body, now());
      const id = Number(r.lastInsertRowid);
      const add = db.prepare("INSERT INTO _message_recipients (message_id, recipient) VALUES (?, ?)");
      for (const recipient of recipients) add.run(id, recipient);
      db.exec("COMMIT");
      return { sent: id, to: recipients };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }, { writes: true }),
);

server.registerTool(
  "list_messages",
  {
    description: `Your mailbox, newest first. box "inbox": messages sent to you (read: whether they were delivered to you already); box "sent": messages you sent, with who has read them. Default limit 20, max ${MAX_MESSAGES}; next_offset when there are more.`,
    inputSchema: {
      box: z.enum(["inbox", "sent"]),
      limit: z.number().int().min(1).max(MAX_MESSAGES).optional(),
      offset: z.number().int().min(0).optional(),
    },
  },
  tool(({ box, limit = 20, offset = 0 }: { box: "inbox" | "sent"; limit?: number; offset?: number }) => {
    const inbox = box === "inbox";
    const from = inbox
      ? "FROM _messages m JOIN _message_recipients r ON r.message_id = m.id WHERE r.recipient = ?"
      : "FROM _messages m WHERE m.sender = ?";
    const { n } = db.prepare(`SELECT count(*) AS n ${from}`).get(EXPERT) as { n: number };
    const rows = db
      .prepare(`SELECT m.id, m.sender, m.subject, m.body, m.created_at${inbox ? ", r.read_at" : ""} ${from} ORDER BY m.id DESC LIMIT ? OFFSET ?`)
      .all(EXPERT, limit, offset) as unknown as (MessageRow & { read_at?: string | null })[];
    const messages = rows.map((m) => {
      const recipients = recipientsOf(m.id);
      return {
        id: m.id,
        from: m.sender,
        to: inbox ? recipients.map((r) => r.recipient) : recipients.map((r) => ({ expert: r.recipient, read: r.read_at !== null })),
        subject: m.subject,
        body: m.body,
        sent_at: m.created_at,
        ...(inbox ? { read: m.read_at !== null } : {}),
      };
    });
    const next = offset + messages.length;
    return { total: n, messages, ...(next < n ? { next_offset: next } : {}) };
  }),
);

await server.connect(new StdioServerTransport());
