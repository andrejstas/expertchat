// Built-in "tasks" MCP server, given to every expert: the user's task list (_tasks in the
// same SQLite file as the db tool's tables and the mailbox). created_by comes from
// EXPERT_CHAT_EXPERT_ID, never from the model. Experts list, add and change tasks; only the
// user deletes them, in the app. Self-contained (relative .ts imports): Node runs it directly.
import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { openDatabase, restoreFromDump, writeDump } from "../db/dump.ts";
import { PRIORITIES, STATUSES, TaskError, addTask, ensureTasksTable, listTasks, updateTask, type TaskRow } from "./schema.ts";
import { TASKS_INSTRUCTIONS } from "./instructions.ts";

const EXPERT = process.env.EXPERT_CHAT_EXPERT_ID ?? "";
const DB_PATH = process.env.EXPERT_CHAT_DB_PATH ?? "";
const DUMP_PATH = process.env.EXPERT_CHAT_DB_DUMP_PATH ?? "";
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(EXPERT) || !DB_PATH) {
  console.error("tasks server: EXPERT_CHAT_EXPERT_ID and EXPERT_CHAT_DB_PATH are required");
  process.exit(1);
}

if (DUMP_PATH && !fs.existsSync(DB_PATH) && fs.existsSync(DUMP_PATH)) {
  restoreFromDump(DB_PATH, DUMP_PATH);
}
const db = openDatabase(DB_PATH);
db.exec("BEGIN IMMEDIATE");
try {
  ensureTasksTable(db);
  db.exec("COMMIT");
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
}

// Nulls left out, so the model reads less.
function compact(t: TaskRow): Record<string, unknown> {
  return Object.fromEntries(Object.entries(t).filter(([, v]) => v !== null));
}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

// The write is already committed when the dump fails, so report it on stderr instead
// of failing the call (the model would retry and add the task twice).
function tool<A>(fn: (args: A) => unknown, { writes = false } = {}) {
  return async (args: A) => {
    try {
      const value = fn(args);
      if (writes && DUMP_PATH) {
        try {
          writeDump(db, DUMP_PATH);
        } catch (e) {
          console.error(`tasks server: could not write ${DUMP_PATH}: ${(e as Error).message}`);
        }
      }
      return result(value);
    } catch (e) {
      const known = e instanceof TaskError || (e as { code?: string }).code === "ERR_SQLITE_ERROR";
      if (!known) throw e;
      return { content: [{ type: "text" as const, text: `Error: ${(e as Error).message}` }], isError: true };
    }
  };
}

const server = new McpServer({ name: "expert-chat-tasks", version: "1.0.0" }, { instructions: TASKS_INSTRUCTIONS });

const MAX_TASKS = 200;
const fields = {
  notes: z.string().max(5000).nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  due_date: z.string().nullable().optional().describe("YYYY-MM-DD; null removes it"),
  estimate_min: z.number().int().positive().nullable().optional().describe("whole minutes"),
};

server.registerTool(
  "list_tasks",
  {
    description: `The task list. show "open" (default): todo and doing, by due date (none last), then priority. "closed": done and cancelled, last changed first. "all": both. Default limit 50, max ${MAX_TASKS}; next_offset when there are more.`,
    inputSchema: {
      show: z.enum(["open", "closed", "all"]).optional(),
      limit: z.number().int().min(1).max(MAX_TASKS).optional(),
      offset: z.number().int().min(0).optional(),
    },
  },
  tool(({ show = "open", limit = 50, offset = 0 }: { show?: "open" | "closed" | "all"; limit?: number; offset?: number }) => {
    const { total, tasks } = listTasks(db, show, limit, offset);
    const next = offset + tasks.length;
    return { total, tasks: tasks.map(compact), ...(next < total ? { next_offset: next } : {}) };
  }),
);

server.registerTool(
  "add_task",
  {
    description: "Add a task (only when the user asked or approved it). Returns the new task with its id.",
    inputSchema: { title: z.string().min(1).max(200), ...fields },
  },
  tool((args: Record<string, unknown>) => ({ added: compact(addTask(db, EXPERT, stripUndefined(args))) }), { writes: true }),
);

server.registerTool(
  "update_task",
  {
    description: "Change a task's fields (only the ones given; only when the user asked or approved it), e.g. status done. Returns the task and what changed.",
    inputSchema: {
      id: z.number().int(),
      title: z.string().min(1).max(200).optional(),
      status: z.enum(STATUSES).optional(),
      ...fields,
    },
  },
  tool(({ id, ...rest }: { id: number } & Record<string, unknown>) => {
    const { task, changed } = updateTask(db, id, stripUndefined(rest));
    return { updated: compact(task), changed };
  }, { writes: true }),
);

function stripUndefined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

await server.connect(new StdioServerTransport());
