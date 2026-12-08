// The app's side of the mailbox (tables created by mcp/db/server.ts): delivering an
// expert's unread messages with the user's message, marking them read after the reply,
// and the user's view of all messages (list, delete, unread counts).
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DB_DUMP_PATH, DB_PATH } from "./dataDir";
import { restoreFromDump, writeDump } from "../mcp/db/dump.ts";
import { listExperts } from "./experts";
import type { MailMessage } from "./types";

interface Row { id: number; sender: string; subject: string; body: string; created_at: string }

function withMailbox<T>(fn: (db: DatabaseSync) => T, empty: T): T {
  if (!fs.existsSync(DB_PATH)) {
    if (!fs.existsSync(DB_DUMP_PATH)) return empty;
    restoreFromDump(DB_PATH, DB_DUMP_PATH);
  }
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const ready = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_message_recipients'").get();
    return ready ? fn(db) : empty;
  } finally {
    db.close();
  }
}

function dump(db: DatabaseSync): void {
  try {
    writeDump(db, DB_DUMP_PATH);
  } catch (e) {
    console.error(`[mailbox] could not write ${DB_DUMP_PATH}: ${(e as Error).message}`);
  }
}

async function namer(): Promise<(id: string) => string> {
  const names = new Map((await listExperts().catch(() => [])).map((e) => [e.id, e.name]));
  return (id) => names.get(id) ?? id;
}

function toMessages(db: DatabaseSync, rows: Row[], name: (id: string) => string): MailMessage[] {
  const recipients = db.prepare("SELECT recipient, read_at FROM _message_recipients WHERE message_id = ? ORDER BY recipient");
  return rows.map((m) => ({
    id: m.id,
    from: { id: m.sender, name: name(m.sender) },
    to: (recipients.all(m.id) as { recipient: string; read_at: string | null }[]).map((r) => ({
      id: r.recipient,
      name: name(r.recipient),
      readAt: r.read_at,
    })),
    subject: m.subject,
    body: m.body,
    sentAt: m.created_at,
  }));
}

export async function unreadFor(expertId: string): Promise<MailMessage[]> {
  const name = await namer();
  return withMailbox((db) => {
    const rows = db
      .prepare(
        "SELECT m.id, m.sender, m.subject, m.body, m.created_at FROM _messages m JOIN _message_recipients r ON r.message_id = m.id WHERE r.recipient = ? AND r.read_at IS NULL ORDER BY m.id",
      )
      .all(expertId) as unknown as Row[];
    return toMessages(db, rows, name);
  }, []);
}

export function markRead(expertId: string, ids: number[]): void {
  if (ids.length === 0) return;
  withMailbox((db) => {
    db.prepare(
      `UPDATE _message_recipients SET read_at = ? WHERE recipient = ? AND read_at IS NULL AND message_id IN (${ids.map(() => "?").join(", ")})`,
    ).run(new Date().toISOString(), expertId, ...ids);
    dump(db);
  }, undefined);
}

export async function allMessages(): Promise<MailMessage[]> {
  const name = await namer();
  return withMailbox((db) => {
    const rows = db.prepare("SELECT id, sender, subject, body, created_at FROM _messages ORDER BY id DESC").all() as unknown as Row[];
    return toMessages(db, rows, name);
  }, []);
}

export function deleteMessage(id: number): boolean {
  return withMailbox((db) => {
    db.exec("BEGIN IMMEDIATE");
    let deleted: number;
    try {
      deleted = Number(db.prepare("DELETE FROM _messages WHERE id = ?").run(id).changes);
      db.prepare("DELETE FROM _message_recipients WHERE message_id = ?").run(id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    if (deleted) dump(db);
    return deleted > 0;
  }, false);
}

// Unread messages per recipient, and how many arrived after `since` (when the user
// last opened the mailbox).
export function mailSummary(since: string | null): { unread: Record<string, number>; newCount: number } {
  return withMailbox((db) => {
    const unread = Object.fromEntries(
      (db.prepare("SELECT recipient, count(*) AS n FROM _message_recipients WHERE read_at IS NULL GROUP BY recipient").all() as {
        recipient: string;
        n: number;
      }[]).map((r) => [r.recipient, r.n]),
    );
    const { n } = since
      ? (db.prepare("SELECT count(*) AS n FROM _messages WHERE created_at > ?").get(since) as { n: number })
      : (db.prepare("SELECT count(*) AS n FROM _messages").get() as { n: number });
    return { unread, newCount: n };
  }, { unread: {}, newCount: 0 });
}
