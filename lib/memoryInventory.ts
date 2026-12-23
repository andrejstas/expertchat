// Kept free of "@/" and extension-less imports: scripts/expert-session.ts runs it with plain Node.
import fs from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import type { MemoryCategory, MemoryFile } from "./types.ts";

const CATEGORIES: MemoryCategory[] = ["readonly", "editable", "journal", "archived"];

export async function loadMemoryInventory(memoryDir: string | null): Promise<MemoryFile[]> {
  if (!memoryDir) return [];
  const out: MemoryFile[] = [];
  for (const cat of CATEGORIES) {
    const dir = path.join(memoryDir, cat);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith(".md")) continue;
      const abs = path.join(dir, name);
      const stat = await fs.stat(abs);
      if (!stat.isFile()) continue;
      const raw = await fs.readFile(abs, "utf-8");
      const { data, content } = matter(raw);
      const pinned = data.pinned === true;
      out.push({
        category: cat,
        name,
        relativePath: `${cat}/${name}`,
        absolutePath: abs,
        size: stat.size,
        preview: extractPreview(content),
        pinned,
        body: pinned ? content.trim() : undefined,
      });
    }
  }
  out.sort((a, b) => {
    const ci = CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category);
    if (ci !== 0) return ci;
    return a.name.localeCompare(b.name);
  });
  return out;
}

function extractPreview(content: string): string {
  const headings: string[] = [];
  for (const raw of content.split("\n")) {
    const m = /^#{1,3}\s+(.+?)\s*#*\s*$/.exec(raw.trim());
    if (m && m[1]) {
      const text = m[1].replace(/[*_`]/g, "").trim();
      if (text) headings.push(text);
    }
  }
  if (headings.length > 0) {
    const shown = headings.slice(0, 8);
    let out = "Sections: " + shown.join(" · ");
    if (headings.length > shown.length) out += ` (+${headings.length - shown.length} more)`;
    return out.length > 250 ? out.slice(0, 247) + "..." : out;
  }
  for (const raw of content.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith(">")) continue;
    if (/^-{3,}$/.test(trimmed)) continue;
    return trimmed.length > 200 ? trimmed.slice(0, 197) + "..." : trimmed;
  }
  return "";
}
