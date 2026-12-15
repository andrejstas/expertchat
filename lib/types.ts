import type { EditableField, TaskRow } from "../mcp/tasks/schema.ts";

export interface ExpertConfig {
  id: string;
  name: string;
  description: string;
  model: string;
  modelOverride: boolean;
  /** Frontmatter `color:`, one of PALETTE in lib/expertColor.ts; else derived from the id. */
  color: string | null;
  /** Frontmatter `tools: [...]`: names of MCP servers from data/mcp.json this expert may use. */
  toolServers: string[];
  memoryDir: string | null;
  systemPrompt: string;
}

/** A task from the built-in task list, with the name of whoever added it ("You" for the user). */
export interface Task extends TaskRow {
  created_by_name: string;
}

/** A task an expert added or changed during one reply (shown under the reply). */
export interface TaskChange {
  action: "added" | "updated";
  task: Partial<TaskRow> & { id: number; title: string };
  /** For "updated": per changed field, [before, after]. */
  changed?: Partial<Record<EditableField, [unknown, unknown]>>;
}

export interface AttachmentRefLite {
  type: "image" | "pdf" | "text";
  path: string;       // absolute path on server
  relPath: string;
  name: string;
  size: number;
  mime: string;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  timestamp?: string;
  attachments?: AttachmentRefLite[];
  /** On an assistant reply: mailbox messages delivered with the user message before it. */
  mail?: MailMessage[];
  /** On an assistant reply: tasks the expert added or changed. */
  tasks?: TaskChange[];
  /** On an assistant reply: ids of the proposals it made, decided in its card. */
  proposals?: string[];
}

export interface MailExpert {
  id: string;
  name: string;
}

// A message between experts (mailbox), as delivered to one expert or shown to the user.
export interface MailMessage {
  id: number;
  from: MailExpert;
  to: (MailExpert & { readAt?: string | null })[];
  subject: string;
  body: string;
  sentAt: string;
}

export interface ChatRequest {
  expertId?: string;
  messages: ChatMessage[];
}

export type MemoryCategory = "readonly" | "editable" | "journal" | "archived";

export interface MemoryFile {
  category: MemoryCategory;
  name: string;
  relativePath: string;
  absolutePath: string;
  size: number;
  preview: string;
  pinned: boolean;
  body?: string;
}

// A memory file changed by the expert during one reply. Hunk lines are
// prefixed like a unified diff: " " context, "+" added, "-" removed.
export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}

export interface FileChange {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}
