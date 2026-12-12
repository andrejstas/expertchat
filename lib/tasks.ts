// The app's side of the task list (mcp/tasks/schema.ts has the table and the rules): the
// user's Tasks view lists, adds, changes and deletes tasks. Every write rewrites db.sql.
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DB_DUMP_PATH, DB_PATH } from "./dataDir";
import { openDatabase, restoreFromDump, writeDump } from "../mcp/db/dump.ts";
import { addTask, deleteTask, ensureTasksTable, listTasks, updateTask, type TaskRow } from "../mcp/tasks/schema.ts";
import { listExperts } from "./experts";
import type { Task, TaskChange } from "./types";

export { TaskError } from "../mcp/tasks/schema.ts";

function withTasks<T>(fn: (db: DatabaseSync) => T): T {
  if (!fs.existsSync(DB_PATH) && fs.existsSync(DB_DUMP_PATH)) restoreFromDump(DB_PATH, DB_DUMP_PATH);
  const db = openDatabase(DB_PATH);
  try {
    ensureTasksTable(db);
    return fn(db);
  } finally {
    db.close();
  }
}

function dump(db: DatabaseSync): void {
  try {
    writeDump(db, DB_DUMP_PATH);
  } catch (e) {
    console.error(`[tasks] could not write ${DB_DUMP_PATH}: ${(e as Error).message}`);
  }
}

async function namer(): Promise<(id: string) => string> {
  const names = new Map((await listExperts().catch(() => [])).map((e) => [e.id, e.name]));
  return (id) => (id === "user" ? "You" : names.get(id) ?? id);
}

function toTask(row: TaskRow, name: (id: string) => string): Task {
  return { ...row, created_by_name: name(row.created_by) };
}

const CLOSED_DAYS = 7;

// Every open task, and the ones done in the last week (to undo a mistake).
export async function tasksForView(): Promise<Task[]> {
  const name = await namer();
  return withTasks((db) => {
    const open = listTasks(db, "open", 10_000).tasks;
    const since = new Date(Date.now() - CLOSED_DAYS * 86_400_000).toISOString();
    const done = db
      .prepare("SELECT * FROM _tasks WHERE status = 'done' AND done_at >= ? ORDER BY done_at DESC")
      .all(since) as unknown as TaskRow[];
    return [...open, ...done].map((t) => toTask(t, name));
  });
}

export async function addUserTask(input: Record<string, unknown>): Promise<Task> {
  const name = await namer();
  return withTasks((db) => {
    const task = addTask(db, "user", input);
    dump(db);
    return toTask(task, name);
  });
}

export async function updateUserTask(id: number, input: Record<string, unknown>): Promise<Task> {
  const name = await namer();
  return withTasks((db) => {
    const { task, changed } = updateTask(db, id, input);
    if (Object.keys(changed).length) dump(db);
    return toTask(task, name);
  });
}

export function deleteUserTask(id: number): boolean {
  return withTasks((db) => {
    const deleted = deleteTask(db, id);
    if (deleted) dump(db);
    return deleted;
  });
}

// Open tasks due today or earlier: the badge on the Tasks button. `today` comes from the
// browser, so "today" is the user's own day.
export function dueCount(today: string): number {
  return withTasks((db) => {
    const { n } = db
      .prepare("SELECT count(*) AS n FROM _tasks WHERE status IN ('todo', 'doing') AND due_date IS NOT NULL AND due_date <= ?")
      .get(today) as { n: number };
    return n;
  });
}

// A tasks tool result ({ added } or { updated, changed }) as a change to show under the
// reply, merged into the changes so far: one entry per task, an add followed by updates
// stays an add, and updates keep the first "before" and the last "after".
export function addTaskChange(list: TaskChange[], content: string): TaskChange[] {
  let parsed: { added?: TaskChange["task"]; updated?: TaskChange["task"]; changed?: TaskChange["changed"] };
  try {
    parsed = JSON.parse(content);
  } catch {
    return list;
  }
  const task = parsed.added ?? parsed.updated;
  if (!task || typeof task.id !== "number") return list;
  const prev = list.find((c) => c.task.id === task.id);
  const rest = list.filter((c) => c !== prev);
  if (parsed.added) return [...rest, { action: "added", task }];
  if (prev?.action === "added") return [...rest, { action: "added", task }];
  const changed = { ...(prev?.changed ?? {}) };
  for (const [k, [before, after]] of Object.entries(parsed.changed ?? {}) as [keyof typeof changed, [unknown, unknown]][]) {
    const first = k in changed ? changed[k]![0] : before;
    if (first === after) delete changed[k];
    else changed[k] = [first, after];
  }
  if (!Object.keys(changed).length) return prev ? rest : list;
  return [...rest, { action: "updated", task, changed }];
}
