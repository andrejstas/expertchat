// Built-in "experts" MCP server, for the Expert Auditor: how every expert is set up (its
// file, memory, and what the app adds to every prompt), and proposals: edit_expert for another
// expert's prompt text or description, edit_memory / add_memory_file for another expert's
// editable/ memory, edit_shared for data/shared.md (the user's rules for every expert). It
// writes none of them: each is stored as a "file" proposal (mcp/proposals) that the app writes only
// when the user approves it. Frontmatter other than description (tools, model, memory
// location), the caller's own file and memory outside editable/ can't be proposed.
// Self-contained (relative .ts imports): Node runs it directly.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  CALENDAR_SECTION,
  QUESTIONS_SECTION,
  DIAGRAMS_SECTION,
  formatCurrentTimeSection,
  formatMemorySection,
  formatNewMail,
  formatOtherExpertsSection,
  formatSharedRulesSection,
  readSharedRules,
} from "../../lib/sharedPrompt.ts";
import { DB_INSTRUCTIONS } from "../db/instructions.ts";
import { MAIL_INSTRUCTIONS } from "../mail/instructions.ts";
import { TASKS_INSTRUCTIONS } from "../tasks/instructions.ts";
import type { ExpertConfig, MailMessage } from "../../lib/types.ts";
import { filePayload, newProposal, readProposal, saveProposal, type FilePayload, type Proposal } from "../proposals/store.ts";

const SELF = process.env.EXPERT_CHAT_EXPERT_ID ?? "";
const EXPERTS_DIR = process.env.EXPERT_CHAT_EXPERTS_DIR ?? "";
const MEMORY_DIR = process.env.EXPERT_CHAT_MEMORY_DIR ?? "";
const MCP_CONFIG = process.env.EXPERT_CHAT_MCP_CONFIG ?? "";
const SHARED_RULES = process.env.EXPERT_CHAT_SHARED_RULES ?? "";
const PROPOSALS_DIR = process.env.EXPERT_CHAT_PROPOSALS_DIR ?? "";
const GUIDE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "creating-experts.md");
const EXPERT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const CATEGORIES = ["readonly", "editable", "journal", "archived"];
const MEMORY_FILE_NAME = /^[a-z0-9][a-z0-9._-]*\.md$/;

if (!EXPERT_ID.test(SELF) || !EXPERTS_DIR || !MEMORY_DIR || !PROPOSALS_DIR) {
  console.error("experts server: EXPERT_CHAT_EXPERT_ID, EXPERT_CHAT_EXPERTS_DIR, EXPERT_CHAT_MEMORY_DIR and EXPERT_CHAT_PROPOSALS_DIR are required");
  process.exit(1);
}

class UserError extends Error {}

function result(value: unknown) {
  return { content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] };
}

function tool<A>(fn: (args: A) => unknown) {
  return async (args: A) => {
    try {
      return result(fn(args));
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      return { content: [{ type: "text" as const, text: `Error: ${e.message}` }], isError: true };
    }
  };
}

function expertIds(): string[] {
  return fs
    .readdirSync(EXPERTS_DIR)
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .map((f) => f.slice(0, -3))
    .filter((id) => EXPERT_ID.test(id))
    .sort();
}

const fileOf = (id: string) => path.join(EXPERTS_DIR, `${id}.md`);

function readExpert(id: string): { raw: string; data: Record<string, unknown>; body: string } {
  if (!expertIds().includes(id)) throw new UserError(`No expert "${id}". Experts: ${expertIds().join(", ")}.`);
  const raw = fs.readFileSync(fileOf(id), "utf-8");
  const { data, content } = matter(raw);
  return { raw, data, body: content };
}

// Same rules as lib/experts.ts: memoryDir false/null = none, a string is relative to
// the experts folder, otherwise memory/<id> when it exists.
function memoryDirOf(id: string, data: Record<string, unknown>): string | null {
  if (data.memoryDir === false || data.memoryDir === null) return null;
  const dir = typeof data.memoryDir === "string" ? path.resolve(EXPERTS_DIR, data.memoryDir) : path.join(MEMORY_DIR, id);
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? dir : null;
}

function memoryFiles(dir: string): { path: string; size: number; headings: string[] }[] {
  const out = [];
  for (const cat of CATEGORIES) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(dir, cat));
    } catch {
      continue;
    }
    for (const name of names.filter((n) => n.endsWith(".md")).sort()) {
      const abs = path.join(dir, cat, name);
      if (!fs.statSync(abs).isFile()) continue;
      const text = fs.readFileSync(abs, "utf-8");
      const headings = text.split("\n").filter((l) => /^#{1,3}\s/.test(l)).slice(0, 12).map((l) => l.trim());
      out.push({ path: `${cat}/${name}`, size: Buffer.byteLength(text), headings });
    }
  }
  return out;
}

function registeredTools(): string[] {
  try {
    return Object.keys(JSON.parse(fs.readFileSync(MCP_CONFIG, "utf-8")).mcpServers ?? {}).sort();
  } catch {
    return [];
  }
}

function sharedSection(): string {
  if (!SHARED_RULES) return "(not configured)";
  return formatSharedRulesSection(readSharedRules(SHARED_RULES)) || "(empty: data/shared.md is missing or empty, so nothing is added)";
}

function sharedRules(): string {
  const others = expertIds().map((id) => {
    const { data } = readExpert(id);
    return { id, name: String(data.name ?? id), description: String(data.description ?? "") } as ExpertConfig;
  });
  const sample: MailMessage = {
    id: 7,
    from: { id: "job-hunter", name: "Job Hunter" },
    to: [{ id: "organizer", name: "Organizer" }],
    subject: "<subject>",
    body: "<message text>",
    sentAt: new Date().toISOString(),
  };
  return `# What the app adds around every expert's own prompt

The expert's file body is its system prompt. The app (expert-chat) adds the sections below, the same for every expert. 1a comes from data/shared.md, the user's own rules, which edit_shared changes. Everything else lives in the app's code: propose changes there to the user, who has them made in the app.

## 1. Appended to the system prompt of every expert, in this order

### 1a. Shared rules (data/shared.md)

${sharedSection()}

### 1b. Diagrams

${DIAGRAMS_SECTION}

### 1c. Calendar events (.ics blocks)

${CALENDAR_SECTION}

### 1d. Questions for the user (marked ⟦ ⟧, answered by quoting)

${QUESTIONS_SECTION}

### 1e. Other experts (each expert sees all the others; shown here as one list)

${formatOtherExpertsSection(others)}

### 1f. Memory rules (only for experts with memory files; the real section also lists that expert's files with previews, and inlines files marked pinned)

${formatMemorySection("<the expert's memory folder>", [])}

## 2. Added to every user message

### 2a. Current time

${formatCurrentTimeSection()}

### 2b. New messages from other experts (only when there is unread mail)

${formatNewMail([sample])}

### 2c. Prior conversation (only when the chat's session can't be resumed): the earlier turns as "User:" / "Assistant:" lines.

## 3. Tools

- Every expert: WebFetch, WebSearch.
- Read, Edit, Write: when it has memory files, or the user attached files. The app's permissions allow them only in its own memory folder (read and write) and the chat's attachments (read); anything else is refused.
- mail and tasks (built in): every expert, without listing them in \`tools:\`.
- MCP tools from the expert's \`tools:\` frontmatter. Each tool server sends its own instructions to the model as well.
- Built in: db (own tables, sharing) and experts (this tool). Registered in data/mcp.json: ${registeredTools().join(", ") || "none"}; their instructions come from those servers and aren't shown here.

### 3a. The mail tool's instructions (every expert; the real ones end with the experts it can write to)

${MAIL_INSTRUCTIONS}

### 3b. The tasks tool's instructions (every expert)

${TASKS_INSTRUCTIONS}

### 3c. The db tool's instructions (experts with \`tools: [db]\`; the real ones end with the tables shared with that expert)

${DB_INSTRUCTIONS}`;
}

const INSTRUCTIONS = `How the experts in this app are set up, for auditing them: list_experts, read_expert (the whole file), read_shared_rules (what the app adds to every expert's prompt, including the user's data/shared.md, plus the mail, tasks and db tools' instructions), read_guide (the guide for writing experts), list_memory / read_memory (an expert's memory).

Changes are proposals: edit_expert (another expert's prompt text or description), edit_memory / add_memory_file (another expert's memory file in editable/, its current facts; readonly/ is the user's, journal/ is a record of what happened, archived/ is closed: e.g. a fact that's out of date, contradicts another expert's, or belongs to another expert) and edit_shared (data/shared.md, the user's rules added to every expert's prompt: a rule several experts repeat belongs there, and then out of their prompts). None of them writes anything. The app shows everything you proposed in a reply as one card under it, with the exact changes, and writes them only when the user approves (all of them, or none). Propose only what the user asked for or what you recommend and say why; don't repeat the changes as text, the card shows them. Several changes to one file in a reply become one proposal. The read tools show files as they are, without your pending proposals. At the start of the user's next message you'll see which were approved (and written) or rejected; a proposal whose file changed in the meantime can't be approved, so propose it again from the file as it is. Keep data/shared.md short: every expert reads it on every message. You can't change your own file (your own memory you change with your usual tools, under the memory rules), the frontmatter besides description (tools, model, memory location), the app's own sections or the guide: propose those to the user.`;

const server = new McpServer({ name: "expert-chat-experts", version: "1.0.0" }, { instructions: INSTRUCTIONS });

server.registerTool(
  "list_experts",
  { description: "Every expert: id, name, description, tools, model override, memory (folder and file count), prompt length. you: true marks your own file, which you can't edit.", inputSchema: {} },
  tool(() =>
    expertIds().map((id) => {
      const { data, body } = readExpert(id);
      const memory = memoryDirOf(id, data);
      return {
        id,
        name: data.name,
        description: data.description,
        tools: Array.isArray(data.tools) ? data.tools : [],
        ...(data.model ? { model: data.model } : {}),
        memory: memory ? { folder: path.relative(path.dirname(MEMORY_DIR), memory), files: memoryFiles(memory).length } : null,
        prompt_chars: body.trim().length,
        ...(id === SELF ? { you: true } : {}),
      };
    }),
  ),
);

server.registerTool(
  "read_expert",
  { description: "One expert's whole file: frontmatter and the prompt text (its system prompt).", inputSchema: { id: z.string() } },
  tool(({ id }: { id: string }) => readExpert(id).raw),
);

server.registerTool(
  "read_shared_rules",
  { description: "What the app adds around every expert's own prompt (the user's shared rules from data/shared.md, diagrams, .ics events, the other experts, memory rules, current time, new mail, tools) and the mail, tasks and db tools' instructions.", inputSchema: {} },
  tool(() => sharedRules()),
);

server.registerTool(
  "read_guide",
  { description: "The guide for writing experts (docs/creating-experts.md): frontmatter, prompt sections, memory layout, test checklist.", inputSchema: {} },
  tool(() => fs.readFileSync(GUIDE, "utf-8")),
);

server.registerTool(
  "list_memory",
  { description: "An expert's memory files (readonly/, editable/, journal/, archived/) with size and headings.", inputSchema: { id: z.string() } },
  tool(({ id }: { id: string }) => {
    const dir = memoryDirOf(id, readExpert(id).data);
    return dir ? { files: memoryFiles(dir) } : { files: [], note: `${id} has no memory folder.` };
  }),
);

server.registerTool(
  "read_memory",
  { description: "One memory file of an expert, e.g. editable/situation.md (path from list_memory).", inputSchema: { id: z.string(), path: z.string() } },
  tool(({ id, path: rel }: { id: string; path: string }) => {
    const dir = memoryDirOf(id, readExpert(id).data);
    if (!dir) throw new UserError(`${id} has no memory folder.`);
    const known = memoryFiles(dir).map((f) => f.path);
    if (!known.includes(rel)) throw new UserError(`No memory file "${rel}" for ${id}. Files: ${known.join(", ") || "none"}.`);
    return fs.readFileSync(path.join(dir, rel), "utf-8");
  }),
);

const edit = z.object({
  old_text: z.string().min(1).describe("exact text, occurring once"),
  new_text: z.string().describe("replacement; empty deletes old_text"),
});

// One proposal per file per reply: this server runs for one reply, so a second change to the
// same file builds on the first proposal and replaces it, and the user approves the sum.
const proposedThisReply = new Map<string, Proposal<FilePayload>>();

// This reply's proposal for a file while the user hasn't decided it (the card shows up while
// the reply streams, so it may be approved or rejected before the reply ends).
function pendingFor(file: string): Proposal<FilePayload> | undefined {
  const earlier = proposedThisReply.get(file);
  if (earlier && readProposal(PROPOSALS_DIR, earlier.id)?.status === "pending") return earlier;
  proposedThisReply.delete(file);
  return undefined;
}

// A file's text as the next change starts from it: this reply's pending proposal, else the disk.
function currentText(file: string): string | null {
  const pending = pendingFor(file);
  if (pending) return pending.payload.after;
  try {
    return fs.readFileSync(file, "utf-8");
  } catch {
    return null;
  }
}

function propose(target: string, file: string, after: string) {
  const earlier = pendingFor(file);
  const before = earlier ? earlier.payload.before : (() => {
    try {
      return fs.readFileSync(file, "utf-8");
    } catch {
      return null;
    }
  })();
  if (after === before) throw new UserError(`That leaves ${target} as it is. Nothing was proposed.`);
  const p = newProposal({ expert: SELF, kind: "file", title: target, payload: filePayload(file, before, after), id: earlier?.id });
  saveProposal(PROPOSALS_DIR, p);
  proposedThisReply.set(file, p);
  return {
    proposal: p.id,
    target,
    status: "waiting for the user's approval: nothing is written until they approve it in the app",
    ...(earlier ? { note: "added to this reply's earlier proposal for the same file" } : {}),
  };
}

function applyEdits(text: string, edits: z.infer<typeof edit>[], where: string): string {
  edits.forEach((e, i) => {
    const count = text.split(e.old_text).length - 1;
    if (count !== 1) {
      throw new UserError(`edits[${i}]: old_text occurs ${count} times in ${where}${count ? "; include more of the surrounding text" : ""}. Nothing was proposed.`);
    }
    text = text.replace(e.old_text, () => e.new_text);
  });
  return text;
}

server.registerTool(
  "edit_expert",
  {
    description:
      "Propose a change to another expert's prompt text (replacements applied in order; each old_text must occur exactly once in the prompt as it stands) and/or its description. The user approves or rejects it in the app. Not your own file; no other frontmatter.",
    inputSchema: {
      id: z.string(),
      edits: z.array(edit).max(30).optional(),
      description: z.string().min(1).max(400).optional().describe("new description (one line, shown in the sidebar)"),
    },
  },
  tool(({ id, edits = [], description }: { id: string; edits?: z.infer<typeof edit>[]; description?: string }) => {
    if (id === SELF) throw new UserError("You can't change your own file; the user changes it.");
    if (!edits.length && description === undefined) throw new UserError("Nothing to change: give edits or description.");
    readExpert(id);
    const raw = currentText(fileOf(id)) ?? "";
    const data = matter(raw).data;
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
    if (!m) throw new UserError(`${id}.md has no frontmatter.`);
    let front = m[1];
    const body = applyEdits(raw.slice(m[0].length), edits, "the prompt");

    if (description !== undefined) {
      const value = description.replace(/\s+/g, " ").trim();
      const lines = front.split("\n");
      const at = lines.findIndex((l) => /^description:/.test(l));
      if (at === -1 || /^\s/.test(lines[at + 1] ?? "")) throw new UserError(`Can't find a one-line description in ${id}.md; the user has to change it.`);
      const plain = `description: ${value}`;
      const plainOk = (() => {
        try {
          return matter(`---\n${plain}\n---\n`).data.description === value;
        } catch {
          return false;
        }
      })();
      lines[at] = plainOk ? plain : `description: ${JSON.stringify(value)}`;
      front = lines.join("\n");
    }

    const next = `---\n${front}\n---\n${body}`;
    const parsed = matter(next).data;
    const { description: _a, ...restBefore } = data;
    const { description: _b, ...restAfter } = parsed;
    if (JSON.stringify(restBefore) !== JSON.stringify(restAfter) || !parsed.name || !parsed.description) {
      throw new UserError("The change would alter the frontmatter. Nothing was proposed.");
    }
    return propose(`experts/${id}.md`, fileOf(id), next);
  }),
);

// Another expert's memory folder, for proposals: not the caller's own, and only when it has one.
function otherMemoryDir(id: string): string {
  if (id === SELF) throw new UserError("That's your own memory: change it with your usual tools, under the memory rules.");
  const dir = memoryDirOf(id, readExpert(id).data);
  if (!dir) throw new UserError(`${id} has no memory folder; the user sets one up.`);
  return dir;
}

server.registerTool(
  "edit_memory",
  {
    description:
      "Propose a change to one of another expert's memory files in editable/ (path from list_memory, e.g. editable/situation.md): exact replacements, applied in order; each old_text must occur exactly once in the file as it stands. The user approves or rejects it in the app. Not your own memory; not readonly/, journal/ or archived/.",
    inputSchema: { id: z.string(), path: z.string(), edits: z.array(edit).min(1).max(30) },
  },
  tool(({ id, path: rel, edits }: { id: string; path: string; edits: z.infer<typeof edit>[] }) => {
    const dir = otherMemoryDir(id);
    const editable = [
      ...memoryFiles(dir).map((f) => f.path).filter((p) => p.startsWith("editable/")),
      ...[...proposedThisReply.keys()]
        .map(pendingFor)
        .filter((p): p is Proposal<FilePayload> => !!p)
        .filter((p) => p.payload.base === null && path.dirname(p.payload.file) === path.join(dir, "editable"))
        .map((p) => `editable/${path.basename(p.payload.file)}`),
    ];
    if (!editable.includes(rel)) {
      throw new UserError(`Only files in editable/ can be changed. ${id}'s: ${editable.join(", ") || "none"}.`);
    }
    const file = path.join(dir, rel);
    return propose(`memory/${id}/${rel}`, file, applyEdits(currentText(file) ?? "", edits, rel));
  }),
);

server.registerTool(
  "add_memory_file",
  {
    description:
      "Propose a new memory file in another expert's editable/ folder, e.g. editable/flat-renovation.md (lowercase, .md). The user approves or rejects it in the app. Not your own memory; never replaces an existing file (change that with edit_memory).",
    inputSchema: {
      id: z.string(),
      path: z.string().describe('"editable/<name>.md"'),
      content: z.string().min(1).describe("the whole file, markdown; start with a # heading"),
    },
  },
  tool(({ id, path: rel, content }: { id: string; path: string; content: string }) => {
    const dir = otherMemoryDir(id);
    const [cat, name, ...rest] = rel.split("/");
    if (cat !== "editable" || !name || rest.length || !MEMORY_FILE_NAME.test(name)) {
      throw new UserError('The path must be "editable/<name>.md": lowercase letters, digits, dots, dashes or underscores, no subfolders.');
    }
    const file = path.join(dir, "editable", name);
    if (currentText(file) !== null) throw new UserError(`${id} already has ${rel}; change it with edit_memory.`);
    return propose(`memory/${id}/${rel}`, file, `${content.trimEnd()}\n`);
  }),
);

server.registerTool(
  "edit_shared",
  {
    description:
      "Propose a change to data/shared.md, the user's rules added to every expert's system prompt: exact replacements (each old_text must occur once, applied in order) and/or text appended at the end (creates the file when missing). The user approves or rejects it in the app.",
    inputSchema: {
      edits: z.array(edit).max(30).optional(),
      append: z.string().min(1).optional().describe("markdown added at the end, after a blank line"),
    },
  },
  tool(({ edits = [], append }: { edits?: z.infer<typeof edit>[]; append?: string }) => {
    if (!SHARED_RULES) throw new UserError("Shared rules aren't configured in this app.");
    if (!edits.length && append === undefined) throw new UserError("Nothing to change: give edits or append.");
    let text = applyEdits(currentText(SHARED_RULES) ?? "", edits, "data/shared.md");
    if (append !== undefined) text = `${text.trimEnd()}${text.trim() ? "\n\n" : ""}${append.trim()}\n`;
    return propose("shared.md", SHARED_RULES, text);
  }),
);

await server.connect(new StdioServerTransport());
