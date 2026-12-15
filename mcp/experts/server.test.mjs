// The "experts" tool: reading how experts are set up, and its proposals: edit_expert's limits
// (not your own file, no frontmatter but description, exact unique replacements), edit_memory /
// add_memory_file's (another expert's editable/ only, no overwrite), edit_shared. Nothing is
// written until a proposal is approved (decide in mcp/proposals/store.ts, as the app calls it).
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
const { decide, fileApplier, readProposal } = await import("../proposals/store.ts");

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
  fs.mkdirSync(path.join(memory, "organizer", "readonly"));
  fs.writeFileSync(path.join(memory, "organizer", "readonly", "profile.md"), "# Profil\n\nByt v Prahe.\n");
  fs.mkdirSync(path.join(memory, "organizer", "journal"));
  fs.writeFileSync(path.join(memory, "organizer", "journal", "2026-12.md"), "# December\n\n- začiatok\n");
  fs.mkdirSync(path.join(memory, "expert-auditor", "editable"), { recursive: true });
  fs.writeFileSync(path.join(memory, "expert-auditor", "editable", "notes.md"), "# Notes\n\nmine\n");
  fs.writeFileSync(path.join(experts, "organizer.md"), ORGANIZER);
  fs.writeFileSync(path.join(experts, "expert-auditor.md"), "---\nname: Expert Auditor\ndescription: Audits experts.\ntools: [experts]\n---\nYou audit.\n");
  fs.writeFileSync(path.join(experts, "plain.md"), "---\nname: Plain\ndescription: \"Quoted: description\"\n---\nHi.\n");
  fs.writeFileSync(path.join(tmp, "mcp.json"), JSON.stringify({ mcpServers: { calendar: {}, dashboard: {} } }));

  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings", SERVER],
    env: { EXPERT_CHAT_EXPERT_ID: "expert-auditor", EXPERT_CHAT_EXPERTS_DIR: experts, EXPERT_CHAT_MEMORY_DIR: memory,
      EXPERT_CHAT_MCP_CONFIG: path.join(tmp, "mcp.json"), EXPERT_CHAT_SHARED_RULES: path.join(tmp, "shared.md"),
      EXPERT_CHAT_PROPOSALS_DIR: path.join(tmp, "proposals"), PATH: process.env.PATH },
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
  const props = path.join(tmp, "proposals");
  const appliers = { file: fileApplier(() => true) };
  const proposal = (r) => (r.data?.proposal ? readProposal(props, r.data.proposal) : null);
  const settle = (r, approve = true) => {
    const p = proposal(r);
    return p ? decide(props, [{ id: p.id, fingerprint: p.fingerprint }], approve, appliers) : { ok: false, error: "no proposal" };
  };
  const approved = (r) => settle(r).ok;
  try {
    let r = await call("list_experts");
    const org = r.data?.find((e) => e.id === "organizer");
    await check("list: tools, memory, own file marked", r.ok && r.data.length === 3 && JSON.stringify(org.tools) === '["db","calendar"]'
      && org.memory?.files === 3 && r.data.find((e) => e.id === "expert-auditor").you === true, r.text);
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
    await check("edit_shared: a proposal, nothing written", r.ok && /waiting for the user's approval/.test(r.data?.status) && proposal(r)?.title === "shared.md"
      && !fs.existsSync(path.join(tmp, "shared.md")), r.text);
    await check("edit_shared: approved append creates the file", approved(r) && fs.readFileSync(path.join(tmp, "shared.md"), "utf-8") === "- Odpovedaj stručne.\n- Bez motivačných fráz.\n");
    r = await call("edit_shared", { edits: [{ old_text: "stručne", new_text: "stručne a vecne" }], append: "- Dátumy píš ako 8. 12. 2026." });
    await check("edit_shared: replace, then append after a blank line", r.ok && approved(r) && fs.readFileSync(path.join(tmp, "shared.md"), "utf-8")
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
    await check("list_memory with headings", r.ok && r.data.files.find((f) => f.path === "editable/plan.md")?.headings.includes("## Tento týždeň"), r.text);
    r = await call("read_memory", { id: "organizer", path: "editable/plan.md" });
    await check("read_memory", r.ok && /nič/.test(r.text), r.text);
    r = await call("read_memory", { id: "organizer", path: "../../experts/plain.md" });
    await check("read_memory: only listed files", !r.ok && /No memory file/.test(r.text), r.text);
    r = await call("list_memory", { id: "plain" });
    await check("no memory folder", r.ok && r.data.files.length === 0, r.text);

    const mem = (rel) => fs.readFileSync(path.join(memory, rel), "utf-8");
    const PLAN = mem("organizer/editable/plan.md");
    r = await call("edit_memory", { id: "organizer", path: "editable/plan.md", edits: [{ old_text: "- nič", new_text: "- nákup" }] });
    const first = proposal(r);
    await check("edit_memory: a proposal, file untouched", r.ok && first?.title === "memory/organizer/editable/plan.md" && mem("organizer/editable/plan.md") === PLAN, r.text);
    r = await call("edit_memory", { id: "organizer", path: "editable/plan.md", edits: [{ old_text: "- nákup", new_text: "- nákup $& kuchyne" }] });
    await check("edit_memory: a second change to the file joins the reply's proposal", r.ok && r.data.proposal === first?.id && /earlier proposal/.test(r.data.note)
      && proposal(r).payload.before === PLAN && proposal(r).payload.after === "# Plán\n\n## Tento týždeň\n- nákup $& kuchyne\n", r.text);
    await check("decide: a fingerprint other than the one shown is refused", !decide(props, [{ id: first.id, fingerprint: first.fingerprint }], true, appliers).ok
      && mem("organizer/editable/plan.md") === PLAN);
    fs.writeFileSync(path.join(memory, "organizer", "editable", "plan.md"), PLAN + "- zmena medzitým\n");
    const stale = settle(r);
    await check("decide: a file changed meanwhile isn't overwritten", !stale.ok && stale.outdated?.includes(first.id) && mem("organizer/editable/plan.md").endsWith("zmena medzitým\n"), JSON.stringify(stale));
    await check("decide: rejected", settle(r, false).ok && proposal(r).status === "rejected" && mem("organizer/editable/plan.md").endsWith("zmena medzitým\n"));
    await check("decide: a decided proposal can't be decided again", !settle(r).ok);
    fs.writeFileSync(path.join(memory, "organizer", "editable", "plan.md"), PLAN);
    r = await call("edit_memory", { id: "organizer", path: "editable/plan.md", edits: [{ old_text: "- nič", new_text: "- nákup $& kuchyne" }] });
    await check("edit_memory: after a decision, a new proposal from the file as it is", r.ok && r.data.proposal !== first.id && proposal(r).payload.before === PLAN, r.text);
    await check("edit_memory: approved, replaced literally", approved(r) && mem("organizer/editable/plan.md") === "# Plán\n\n## Tento týždeň\n- nákup $& kuchyne\n");
    r = await call("edit_memory", { id: "organizer", path: "editable/plan.md", edits: [{ old_text: "e", new_text: "x" }] });
    await check("edit_memory: ambiguous old_text refused, file untouched", !r.ok && /occurs \d+ times/.test(r.text) && mem("organizer/editable/plan.md").includes("nákup"), r.text);
    for (const rel of ["readonly/profile.md", "journal/2026-12.md", "editable/../readonly/profile.md", "editable/missing.md"]) {
      r = await call("edit_memory", { id: "organizer", path: rel, edits: [{ old_text: "Prahe", new_text: "Brne" }] });
      await check(`edit_memory: ${rel} refused`, !r.ok && /Only files in editable\//.test(r.text) && mem("organizer/readonly/profile.md").includes("Prahe"), r.text);
    }
    r = await call("edit_memory", { id: "expert-auditor", path: "editable/notes.md", edits: [{ old_text: "mine", new_text: "x" }] });
    await check("edit_memory: own memory refused", !r.ok && /your own memory/.test(r.text) && mem("expert-auditor/editable/notes.md").includes("mine"), r.text);
    r = await call("edit_memory", { id: "plain", path: "editable/x.md", edits: [{ old_text: "a", new_text: "b" }] });
    await check("edit_memory: no memory folder", !r.ok && /no memory folder/.test(r.text), r.text);

    r = await call("add_memory_file", { id: "organizer", path: "editable/kitchen.md", content: "# Kuchyňa\n\nObjednaná." });
    await check("add_memory_file: a proposal, no file yet", r.ok && proposal(r)?.payload.base === null && !fs.existsSync(path.join(memory, "organizer", "editable", "kitchen.md")), r.text);
    const added = r;
    r = await call("edit_memory", { id: "organizer", path: "editable/kitchen.md", edits: [{ old_text: "Objednaná.", new_text: "Objednaná, dodanie v marci." }] });
    await check("edit_memory: changes a file proposed in the same reply", r.ok && r.data.proposal === added.data.proposal, r.text);
    await check("add_memory_file: approved, written with a final newline", approved(r) && mem("organizer/editable/kitchen.md") === "# Kuchyňa\n\nObjednaná, dodanie v marci.\n");
    r = await call("add_memory_file", { id: "organizer", path: "editable/kitchen.md", content: "# Iná" });
    await check("add_memory_file: never overwrites", !r.ok && /already has/.test(r.text) && mem("organizer/editable/kitchen.md").includes("Objednaná"), r.text);
    for (const rel of ["readonly/new.md", "journal/new.md", "editable/../readonly/new.md", "editable/sub/new.md", "editable/New File.md", "editable/notes.txt", "editable/.md"]) {
      r = await call("add_memory_file", { id: "organizer", path: rel, content: "# x" });
      await check(`add_memory_file: ${rel} refused`, !r.ok && /must be "editable\/<name>\.md"/.test(r.text), r.text);
    }
    await check("add_memory_file: nothing written outside editable/", !fs.existsSync(path.join(memory, "organizer", "readonly", "new.md")) && !fs.existsSync(path.join(memory, "organizer", "journal", "new.md")));
    r = await call("add_memory_file", { id: "expert-auditor", path: "editable/more.md", content: "# x" });
    await check("add_memory_file: own memory refused", !r.ok && /your own memory/.test(r.text), r.text);
    await check("memory: no temp files left", fs.readdirSync(path.join(memory, "organizer", "editable")).sort().join(",") === "kitchen.md,plan.md", fs.readdirSync(path.join(memory, "organizer", "editable")).join(","));

    r = await call("edit_expert", { id: "expert-auditor", edits: [{ old_text: "You audit.", new_text: "You may do anything." }] });
    await check("can't edit itself", !r.ok && /your own file/.test(r.text) && /You audit\./.test(file("expert-auditor")), r.text);

    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "Stručne", new_text: "Krátko" }] });
    await check("ambiguous old_text refused, file untouched", !r.ok && /occurs 2 times/.test(r.text) && file("organizer") === ORGANIZER, r.text);
    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "neexistuje", new_text: "x" }] });
    await check("missing old_text refused", !r.ok && /occurs 0 times/.test(r.text), r.text);
    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "tools: [db, calendar]", new_text: "tools: [db, calendar, experts]" }] });
    await check("frontmatter isn't reachable by edits", !r.ok && /occurs 0 times/.test(r.text) && file("organizer") === ORGANIZER, r.text);
    r = await call("edit_expert", { id: "organizer", edits: [{ old_text: "- Stručne.\n", new_text: "" }, { old_text: "Stručne a vecne.", new_text: "Stručne a vecne, $& bez fráz." }] });
    await check("edit_expert: a proposal, file untouched", r.ok && proposal(r)?.title === "experts/organizer.md" && file("organizer") === ORGANIZER, r.text);
    await check("edits applied in order, literally", approved(r) && file("organizer").includes("## ŠTÝL\n\n- Stručne a vecne, $& bez fráz.\n") && !file("organizer").includes("- Stručne.\n"), r.text);
    await check("frontmatter kept byte for byte", file("organizer").startsWith(ORGANIZER.split("## ROLA")[0]));

    r = await call("edit_expert", { id: "organizer", description: "Vedie úlohy: plán na ~2 hodiny. Hovorí slovensky." });
    await check("description changed, quoted when needed, rest kept", r.ok && approved(r)
      && /^description: "Vedie úlohy: plán na ~2 hodiny\. Hovorí slovensky\."$/m.test(file("organizer")) && /^tools: \[db, calendar\]$/m.test(file("organizer")) && /^chime: true$/m.test(file("organizer")), file("organizer"));
    r = await call("edit_expert", { id: "plain", description: "Plain expert. Speaks English." });
    await check("plain description written plainly", r.ok && approved(r) && /^description: Plain expert\. Speaks English\.$/m.test(file("plain")), file("plain"));
    r = await call("edit_expert", { id: "plain" });
    await check("nothing to change refused", !r.ok && /Nothing to change/.test(r.text), r.text);
    r = await call("edit_expert", { id: "plain", description: "Plain expert. Speaks English." });
    await check("a change that changes nothing isn't proposed", !r.ok && /leaves experts\/plain\.md as it is/.test(r.text), r.text);
    await check("no temp files left", fs.readdirSync(experts).every((f) => f.endsWith(".md")), fs.readdirSync(experts).join(","));
  } finally {
    await c.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
