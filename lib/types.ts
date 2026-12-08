export interface ExpertConfig {
  id: string;
  name: string;
  description: string;
  model: string;
  modelOverride: boolean;
  /** Frontmatter `chime: true`: a soft sound when this expert finishes a reply. */
  chime: boolean;
  /** Frontmatter `tools: [...]`: names of MCP servers from data/mcp.json this expert may use. */
  toolServers: string[];
  memoryDir: string | null;
  systemPrompt: string;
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
