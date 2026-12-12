// The built-in task list: one table (_tasks) in the app's SQLite file, next to the mailbox.
// Used by the tasks MCP server (experts) and by the app (lib/tasks.ts, the user's Tasks view),
// so both apply the same rules. Self-contained (no "@/" imports): Node runs it directly.
import type { DatabaseSync } from "node:sqlite";

export const STATUSES = ["todo", "doing", "done", "cancelled"] as const;
export const PRIORITIES = ["high", "medium", "low"] as const;
export type TaskStatus = (typeof STATUSES)[number];
export type TaskPriority = (typeof PRIORITIES)[number];

export interface TaskRow {
  id: number;
  title: string;
  notes: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  estimate_min: number | null;
  // An expert id, or "user" for tasks the user added in the app.
  created_by: string;
  created_at: string;
  updated_at: string;
  done_at: string | null;
}

export interface TaskInput {
  title?: string;
  notes?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  due_date?: string | null;
  estimate_min?: number | null;
}

export const EDITABLE = ["title", "notes", "status", "priority", "due_date", "estimate_min"] as const;
export type EditableField = (typeof EDITABLE)[number];

export class TaskError extends Error {}

export function ensureTasksTable(db: DatabaseSync): void {
  // AUTOINCREMENT: a deleted task's id is never given again, so "task #<id>" in a
  // calendar note can't come to mean another task.
  db.exec(`CREATE TABLE IF NOT EXISTS _tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    notes TEXT,
    status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'done', 'cancelled')),
    priority TEXT NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
    due_date TEXT,
    estimate_min INTEGER,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    done_at TEXT
  ) STRICT`);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDate(s: string): boolean {
  const m = DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

// Checks and normalizes the fields given; fields left out stay out.
export function checkInput(input: Record<string, unknown>): TaskInput {
  const unknown = Object.keys(input).filter((k) => !(EDITABLE as readonly string[]).includes(k));
  if (unknown.length) throw new TaskError(`Unknown field ${unknown.join(", ")}. Fields: ${EDITABLE.join(", ")}.`);
  const out: TaskInput = {};
  if ("title" in input) {
    const title = typeof input.title === "string" ? input.title.trim().replace(/\s+/g, " ") : "";
    if (!title) throw new TaskError("title can't be empty.");
    if (title.length > 200) throw new TaskError("title: at most 200 characters.");
    out.title = title;
  }
  if ("notes" in input) {
    if (input.notes !== null && typeof input.notes !== "string") throw new TaskError("notes must be text or null.");
    const notes = typeof input.notes === "string" ? input.notes.trim() : "";
    if (notes.length > 5000) throw new TaskError("notes: at most 5000 characters.");
    out.notes = notes || null;
  }
  if ("status" in input) {
    if (!(STATUSES as readonly unknown[]).includes(input.status)) throw new TaskError(`status must be one of ${STATUSES.join(", ")}.`);
    out.status = input.status as TaskStatus;
  }
  if ("priority" in input) {
    if (!(PRIORITIES as readonly unknown[]).includes(input.priority)) throw new TaskError(`priority must be one of ${PRIORITIES.join(", ")}.`);
    out.priority = input.priority as TaskPriority;
  }
  if ("due_date" in input) {
    const v = input.due_date;
    if (v === null || v === "") out.due_date = null;
    else if (typeof v === "string" && validDate(v)) out.due_date = v;
    else throw new TaskError("due_date must be a date YYYY-MM-DD, or null for none.");
  }
  if ("estimate_min" in input) {
    const v = input.estimate_min;
    if (v === null || v === "") out.estimate_min = null;
    else if (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 10_000) out.estimate_min = v;
    else throw new TaskError("estimate_min must be whole minutes (1–10000), or null.");
  }
  return out;
}

const now = () => new Date().toISOString();

export function getTask(db: DatabaseSync, id: number): TaskRow | null {
  return (db.prepare("SELECT * FROM _tasks WHERE id = ?").get(id) as unknown as TaskRow | undefined) ?? null;
}

export function addTask(db: DatabaseSync, createdBy: string, input: Record<string, unknown>): TaskRow {
  const t = checkInput(input);
  if (!t.title) throw new TaskError("title is required.");
  const at = now();
  const status = t.status ?? "todo";
  const r = db
    .prepare(
      `INSERT INTO _tasks (title, notes, status, priority, due_date, estimate_min, created_by, created_at, updated_at, done_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(t.title, t.notes ?? null, status, t.priority ?? "medium", t.due_date ?? null, t.estimate_min ?? null, createdBy, at, at, status === "done" ? at : null);
  return getTask(db, Number(r.lastInsertRowid))!;
}

// Changes the given fields; returns the task and, per changed field, [before, after].
// done_at follows the status: set when it becomes done, cleared when it leaves done.
export function updateTask(
  db: DatabaseSync,
  id: number,
  input: Record<string, unknown>,
): { task: TaskRow; changed: Partial<Record<EditableField, [unknown, unknown]>> } {
  const t = checkInput(input);
  const before = getTask(db, id);
  if (!before) throw new TaskError(`No task ${id}.`);
  const changed: Partial<Record<EditableField, [unknown, unknown]>> = {};
  for (const [k, v] of Object.entries(t) as [EditableField, unknown][]) {
    if (before[k] !== v) changed[k] = [before[k], v];
  }
  const fields = Object.keys(changed) as EditableField[];
  if (!fields.length) return { task: before, changed };
  const at = now();
  const doneAt = changed.status ? (t.status === "done" ? at : null) : before.done_at;
  db.prepare(`UPDATE _tasks SET ${fields.map((f) => `${f} = ?`).join(", ")}, updated_at = ?, done_at = ? WHERE id = ?`)
    .run(...fields.map((f) => t[f] as string | number | null), at, doneAt, id);
  return { task: getTask(db, id)!, changed };
}

export function deleteTask(db: DatabaseSync, id: number): boolean {
  return Number(db.prepare("DELETE FROM _tasks WHERE id = ?").run(id).changes) > 0;
}

// Open tasks by due date (none last), then priority; closed ones newest first.
const OPEN_ORDER = "CASE WHEN due_date IS NULL THEN 1 ELSE 0 END, due_date, CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, id";

export function listTasks(
  db: DatabaseSync,
  which: "open" | "closed" | "all",
  limit: number,
  offset = 0,
): { total: number; tasks: TaskRow[] } {
  const where = which === "open" ? "WHERE status IN ('todo', 'doing')" : which === "closed" ? "WHERE status IN ('done', 'cancelled')" : "";
  const order = which === "closed" ? "updated_at DESC, id DESC" : which === "open" ? OPEN_ORDER : `status IN ('done', 'cancelled'), ${OPEN_ORDER}`;
  const { n } = db.prepare(`SELECT count(*) AS n FROM _tasks ${where}`).get() as { n: number };
  const tasks = db.prepare(`SELECT * FROM _tasks ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(limit, offset) as unknown as TaskRow[];
  return { total: n, tasks };
}
