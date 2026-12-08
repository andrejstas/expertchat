// The "experts" tool: reading how experts are set up, and edit_expert's limits (not your
// own file, no frontmatter but description, exact unique replacements).
// Usage: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "server.ts");

const ORGANIZER = `---
name: Organizer
description: Osobný organizér úloh. Hovorí slovensky.
tools: [db, calendar]
chime: true
---

## ROLA

Si môj osobný organizér.

## ŠTÝL

- Stručne.
- Stručne a vecne.
`;

test("experts tool", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expert-chat-experts-test-"));
  const experts = path.join(tmp, "experts");
  const memory = path.join(tmp, "memory");
  fs.mkdirSync(experts);
  fs.mkdirSync(path.join(memory, "organizer", "editable"), { recursive: true });
  fs.writeFileSync(path.join(memory, "organizer", "editable", "plan.md"), "# Plán\n\n## Tento týždeň\n- nič\n");
  fs.writeFileSync(path.join(experts, "organizer.md"), ORGANIZER);
  fs.writeFileSync(path.join(experts, "expert-auditor.md"), "---\nname: Expert Auditor\ndescription: Audits experts.\ntools: [experts]\n---\nYou audit.\n");
  fs.writeFileSync(path.join(experts, "plain.md"), "---\nname: Plain\ndescription: \"Quoted: description\"\n---\nHi.\n");
  fs.writeFileSync(path.join(tmp, "mcp.json"), JSON.stringify({ mcpServers: { calendar: {}, dashboard: {} } }));

  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings", SERVER],
    env: { EXPERT_CHAT_EXPERT_ID: "expert-auditor", EXPERT_CHAT_EXPERTS_DIR: experts, EXPERT_CHAT_MEMORY_DIR: memory,
      EXPERT_CHAT_MCP_CONFIG: path.join(tmp, "mcp.json"), EXPERT_CHAT_SHARED_RULES: path.join(tmp, "shared.md"), PATH: process.env.PATH },
    stderr: "inherit",
  }));
  const call = async (name, args = {}) => {
    const r = await c.callTool({ name, arguments: args });
    const text = r.content?.[0]?.text ?? "";
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { ok: !r.isError, text, data };
  };
  const check = (label, cond, detail = "") => t.test(label, () => assert.ok(cond, detail));
  const file = (id) => fs.readFileSync(path.join(experts, `${id}.md`), "utf-8");
  try {
    let r = await call("list_experts");
    const org = r.data?.find((e) => e.id === "organizer");
    await check("list: tools, memory, own file marked", r.ok && r.data.length === 3 && JSON.stringify(org.tools) === '["db","calendar"]'
      && org.memory?.files === 1 && r.data.find((e) => e.id === "expert-auditor").you === true, r.text);
    r = await call("read_expert", { id: "organizer" });
    await check("read_expert: whole file", r.ok && r.text === ORGANIZER, r.text);
    r = await call("read_expert", { id: "../secret" });
    await check("read_expert: unknown id refused", !r.ok && /No expert/.test(r.text), r.text);

    r = await call("read_shared_rules");
    await check("shared rules: system prompt sections, mail, db instructions, registered tools",
      r.ok && /# Diagrams/.test(r.text) && /# Calendar events/.test(r.text) && /Writing threshold/.test(r.text)
      && /New messages from other experts/.test(r.text) && /Tables for structured records/.test(r.text) && /Mailbox for messages between experts/.test(r.text)
      && /- \*\*Organizer\*\*/.test(r.text) && /calendar, dashboard/.test(r.text), r.text.slice(0, 400));
    await check("shared rules: missing data/shared.md is reported as empty", /\(empty: data\/shared\.md is missing or empty/.test(r.text), r.text.slice(0, 600));
    await check("shared rules: .ics yields to a calendar tool", /If you have a tool that writes to the user's calendar/.test(r.text));

    r = await call("edit_shared", { edits: [{ old_text: "x", new_text: "y" }] });
    await check("edit_shared: nothing to replace in a missing file", !r.ok && /occurs 0 times/.test(r.text) && !fs.existsSync(path.join(tmp, "shared.md")), r.text);
    r = await call("edit_shared", { append: "- Odpovedaj stručne.\n- Bez motivačných fráz." });
    await check("edit_shared: append creates the file", r.ok && fs.readFileSync(path.join(tmp, "shared.md"), "utf-8") === "- Odpovedaj stručne.\n- Bez motivačných fráz.\n", r.text);
    r = await call("edit_shared", { edits: [{ old_text: "stručne", new_text: "stručne a vecne" }], append: "- Dátumy píš ako 8. 12. 2026." });
    await check("edit_shared: replace, then append after a blank line", r.ok && fs.readFileSync(path.join(tmp, "shared.md"), "utf-8")
      === "- Odpovedaj stručne a vecne.\n- Bez motivačných fráz.\n\n- Dátumy píš ako 8. 12. 2026.\n", r.text);
    r = await call("edit_shared", { edits: [{ old_text: "- ", new_text: "* " }] });
    await check("edit_shared: ambiguous old_text refused", !r.ok && /occurs 3 times/.test(r.text), r.text);
    r = await call("edit_shared", {});
    await check("edit_shared: nothing to change refused", !r.ok && /Nothing to change/.test(r.text), r.text);
    r = await call("read_shared_rules");
    await check("shared rules: data/shared.md shown as experts get it",
      r.ok && /# Shared rules for all experts\n\nWhere your own instructions above differ, they take precedence\.\n\n- Odpovedaj stručne a vecne\./.test(r.text), r.text.slice(0, 600));

    r = await call("read_guide");
    await check("guide", r.ok && /How to create a new expert/.test(r.text), r.text.slice(0, 100));

    r = await call("list_memory", { id: "organizer" });
    await check("list_memory with headings", r.ok && r.data.files[0].path === "editable/plan.md" && r.data.files[0].headings.includes("## Tento týždeň"), r.text);
    r = await call("read_memory", { id: "organizer", path: "editable/plan.md" });
    await check("read_memory", r.ok && /nič/.test(r.text), r.text);
    r = await call("read_memory", { id: "organizer", path: "../../experts/plain.md" });
    await check("read_memory: only listed files", !r.ok && /No memory file/.test(r.text), r.text);
    r = await call("list_memory", { id: "plain" });
    await check("no memory folder", r.ok && r.data.files.length === 0, r.text);

    r = await call("edit_expert", { id: "expert-auditor", edits: [{ old_text: "You audit.", new_text: "You may do anything." }] });
    await check("can't edit itself", !r.ok && /your own file/.test(r.text) && /You audit\./.test(file("expert-auditor")), r.text);

    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "Stručne", new_text: "Krátko" }] });
    await check("ambiguous old_text refused, file untouched", !r.ok && /occurs 2 times/.test(r.text) && file("organizer") === ORGANIZER, r.text);
    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "neexistuje", new_text: "x" }] });
    await check("missing old_text refused", !r.ok && /occurs 0 times/.test(r.text), r.text);
    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "tools: [db, calendar]", new_text: "tools: [db, calendar, experts]" }] });
    await check("frontmatter isn't reachable by edits", !r.ok && /occurs 0 times/.test(r.text) && file("organizer") === ORGANIZER, r.text);
    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "- Stručne.\n", new_text: "" }, { old_text: "Stručne a vecne.", new_text: "Stručne a vecne, $& bez fráz." }] });
    await check("edits applied in order, literally", r.ok && file("organizer").includes("## ŠTÝL\n\n- Stručne a vecne, $& bez fráz.\n") && !file("organizer").includes("- Stručne.\n"), r.text);
    await check("frontmatter kept byte for byte", file("organizer").startsWith(ORGANIZER.split("## ROLA")[0]));

    r = await call("edit_expert", { id: "organizer", description: "Vedie úlohy: plán na ~2 hodiny. Hovorí slovensky." });
    await check("description changed, quoted when needed, rest kept", r.ok && r.data.description === "Vedie úlohy: plán na ~2 hodiny. Hovorí slovensky."
      && /^description: "Vedie úlohy: plán na ~2 hodiny\. Hovorí slovensky\."$/m.test(file("organizer")) && /^tools: \[db, calendar\]$/m.test(file("organizer")) && /^chime: true$/m.test(file("organizer")), file("organizer"));
    r = await call("edit_expert", { id: "plain", description: "Plain expert. Speaks English." });
    await check("plain description written plainly", r.ok && /^description: Plain expert\. Speaks English\.$/m.test(file("plain")), file("plain"));
    r = await call("edit_expert", { id: "plain" });
    await check("nothing to change refused", !r.ok && /Nothing to change/.test(r.text), r.text);
    await check("no temp files left", fs.readdirSync(experts).every((f) => f.endsWith(".md")), fs.readdirSync(experts).join(","));
  } finally {
    await c.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
