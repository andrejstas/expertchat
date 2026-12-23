import fs from "node:fs/promises";
import crypto from "node:crypto";
import path from "node:path";
import matter from "gray-matter";
import { getSettings } from "./settings";
import { isValidExpertId } from "./expertId";
import { PALETTE, expertColor, isExpertColor } from "./expertColor";
import { toolChoices } from "./mcp";
import { EXPERTS_DIR, MEMORY_DIR } from "./dataDir";
import { loadMemoryInventory } from "./memoryInventory";
import type { ExpertConfig } from "./types";

export { loadMemoryInventory };

export async function listExperts(): Promise<ExpertConfig[]> {
  const entries = await fs.readdir(EXPERTS_DIR).catch(() => [] as string[]);
  const files = entries.filter((f) => f.endsWith(".md") && f !== "README.md");
  const experts = await Promise.all(files.map((f) => loadExpert(f.replace(/\.md$/, ""))));
  return experts;
}

function parseColor(id: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isExpertColor(value)) throw new Error(`Expert "${id}": \`color\` must be one of ${PALETTE.join(", ")}.`);
  return value;
}

function parseToolServers(id: string, value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string" && /^[A-Za-z0-9_-]+$/.test(v))) {
    throw new Error(`Expert "${id}": \`tools\` must be a list of MCP server names from data/mcp.json.`);
  }
  return [...new Set(value as string[])];
}

export async function loadExpert(id: string): Promise<ExpertConfig> {
  const filePath = path.join(EXPERTS_DIR, `${id}.md`);
  const raw = await fs.readFile(filePath, "utf-8");
  const { data, content } = matter(raw);

  if (!data.name || !data.description) {
    throw new Error(`Expert "${id}" missing required frontmatter (name, description).`);
  }

  let memoryDir: string | null;
  if (data.memoryDir === false || data.memoryDir === null) {
    memoryDir = null;
  } else if (typeof data.memoryDir === "string") {
    memoryDir = path.resolve(EXPERTS_DIR, data.memoryDir);
  } else {
    const defaultDir = path.join(MEMORY_DIR, id);
    try {
      const stat = await fs.stat(defaultDir);
      memoryDir = stat.isDirectory() ? defaultDir : null;
    } catch {
      memoryDir = null;
    }
  }

  return {
    id,
    name: data.name,
    description: data.description,
    model: data.model || (await getSettings()).expertModel,
    modelOverride: Boolean(data.model),
    color: parseColor(id, data.color),
    toolServers: parseToolServers(id, data.tools),
    memoryDir,
    systemPrompt: content.trim(),
  };
}

export interface MemorySearchHit {
  relativePath: string;
  // Text around the first match in the file body; empty when only the file name matches.
  snippet: string;
}

export async function searchMemory(memoryDir: string | null, query: string): Promise<MemorySearchHit[]> {
  const q = query.trim().toLowerCase();
  if (!memoryDir || !q) return [];
  const hits: MemorySearchHit[] = [];
  for (const f of await loadMemoryInventory(memoryDir)) {
    const body = matter(await fs.readFile(f.absolutePath, "utf-8")).content;
    const idx = body.toLowerCase().indexOf(q);
    if (idx === -1) {
      if (f.name.toLowerCase().includes(q)) hits.push({ relativePath: f.relativePath, snippet: "" });
      continue;
    }
    const start = Math.max(0, idx - 40);
    const end = Math.min(body.length, idx + q.length + 80);
    const snippet = body.slice(start, end).replace(/\s+/g, " ").trim();
    hits.push({
      relativePath: f.relativePath,
      snippet: (start > 0 ? "…" : "") + snippet + (end < body.length ? "…" : ""),
    });
  }
  return hits;
}

export function isPathInsideMemoryDir(memoryDir: string, candidate: string): boolean {
  const norm = path.resolve(candidate);
  const base = path.resolve(memoryDir);
  return norm === base || norm.startsWith(base + path.sep);
}

export async function createExpert(opts: {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  withMemory: boolean;
}): Promise<void> {
  if (!isValidExpertId(opts.id)) throw new Error("invalid expert id");
  // A colour no other expert has (the least used one once all are taken), kept in the file.
  const used = (await listExperts().catch(() => [])).map((e) => expertColor(e.id, e.color));
  const color = [...PALETTE].sort((a, b) => used.filter((c) => c === a).length - used.filter((c) => c === b).length)[0];
  const file = matter.stringify(`\n${opts.systemPrompt.trim()}\n`, {
    name: opts.name,
    description: opts.description,
    color,
  }, { lineWidth: -1 } as any);
  await fs.mkdir(EXPERTS_DIR, { recursive: true });
  // "wx" fails if the file exists, so an existing expert is never overwritten.
  await fs.writeFile(path.join(EXPERTS_DIR, `${opts.id}.md`), file, { encoding: "utf-8", flag: "wx" });

  if (!opts.withMemory) return;
  const dir = path.join(MEMORY_DIR, opts.id);
  for (const cat of ["readonly", "editable", "journal"]) {
    await fs.mkdir(path.join(dir, cat), { recursive: true });
  }
  const profile = path.join(dir, "readonly", "profile.md");
  await fs.writeFile(
    profile,
    `---\npinned: true\n---\n\n# Profile\n\n- (facts about the user relevant to ${opts.name})\n`,
    { encoding: "utf-8", flag: "wx" },
  ).catch(() => {});
}

export interface EditableExpert {
  name: string;
  description: string;
  color: string | null;
  tools: string[];
  systemPrompt: string;
}

function fileHash(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

// The fields the edit dialog changes, plus the hash of the file it was read from.
export async function readExpertForEdit(id: string): Promise<EditableExpert & { hash: string }> {
  if (!isValidExpertId(id)) throw new Error("invalid expert id");
  const raw = await fs.readFile(path.join(EXPERTS_DIR, `${id}.md`), "utf-8");
  const e = await loadExpert(id);
  return {
    name: e.name, description: e.description, color: e.color, tools: e.toolServers,
    systemPrompt: e.systemPrompt, hash: fileHash(raw),
  };
}

export class ExpertConflictError extends Error {}

// Rewrites the expert's file with the edited fields; other frontmatter (model, memoryDir, …) is kept.
// Refuses when the file changed since it was read (e.g. the Expert Auditor edited it meanwhile).
export async function updateExpert(id: string, input: EditableExpert, baseHash: string): Promise<void> {
  if (!isValidExpertId(id)) throw new Error("invalid expert id");
  const name = input.name.trim();
  const description = input.description.replace(/\s*\n\s*/g, " ").trim();
  const systemPrompt = input.systemPrompt.trim();
  if (!name || /\n/.test(name)) throw new Error("Name is required and must be one line.");
  if (!description) throw new Error("Description is required.");
  if (!systemPrompt) throw new Error("Instructions are required.");
  if (input.color !== null && !isExpertColor(input.color)) throw new Error(`Colour must be one of ${PALETTE.join(", ")}.`);

  const file = path.join(EXPERTS_DIR, `${id}.md`);
  const raw = await fs.readFile(file, "utf-8");
  if (fileHash(raw) !== baseHash) throw new ExpertConflictError("The expert was changed since you opened it. Reopen it and edit again.");

  const parsed = matter(raw);
  const { optional } = await toolChoices();
  const allowed = new Set([...optional, ...parseToolServers(id, parsed.data.tools)]);
  const tools = [...new Set(input.tools)];
  const unknown = tools.filter((t) => !allowed.has(t));
  if (unknown.length) throw new Error(`Unknown tools: ${unknown.join(", ")}.`);

  // A copy: gray-matter caches parsed files and hands out the same data object.
  const data: Record<string, unknown> = { ...parsed.data, name, description };
  if (input.color) data.color = input.color; else delete data.color;
  if (tools.length) data.tools = tools; else delete data.tools;

  const out = matter.stringify(`\n${systemPrompt}\n`, data, { lineWidth: -1, flowLevel: 1 } as any);
  const check = matter(out, {} as any).data;
  if (check.name !== name || check.description !== description) throw new Error("Could not write the frontmatter safely.");
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, out, "utf-8");
  await fs.rename(tmp, file);
}
