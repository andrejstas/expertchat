# How to create a new expert

The quickest way is the **+** button next to "Experts" in the sidebar: give a name, language and brief, Claude drafts the description + system prompt from this guide (`app/api/experts/draft`), you review and create. The rules below still apply — the draft endpoint feeds this file to Claude verbatim, so editing this guide changes what gets drafted.

Each `data/experts/<id>.md` file defines one expert. **This guide is the source of truth — whenever an expert is added or modified, follow these rules.**

## 1. Pick an `id`

- **kebab-case, lowercase**, descriptive. Examples: `fire-advisor`, `ai-mentor`, `travel-planner`.
- The id becomes:
  - Filename: `data/experts/<id>.md`
  - Memory directory: `data/memory/<id>/`
  - Chat history directory: `chats/<id>/`

## 2. Create `data/experts/<id>.md`

Required frontmatter:

```yaml
---
name: Display Name
description: One sentence pitch — shown in the sidebar. Mention the language at the end (e.g. "Speaks Slovak." or "Speaks English.").
---
```

Optional frontmatter:

- `model: <model-id>` — override the model for this expert only. Default: the global model picked in the chat header (stored in `.settings.json`). Leave it out unless the expert genuinely needs a different model.
- `memoryDir: <path>` — custom memory location. Default: `data/memory/<id>/`. Relative paths resolve from the `data/experts/` folder.
- `tools: [name, ...]` — MCP servers this expert may use: the built-in `db` (its own tables in `data/db.sqlite`), the built-in `experts` (reads other experts and proposes changes the user approves in the chat; only for the Expert Auditor) or servers from `data/mcp.json` (see the README). Give only what the expert's job needs; leave it out for a purely conversational expert. Every expert gets the built-in `mail` (messages to other experts) without listing it.
- `color: <name>` — the expert's colour: avatar background, accents, tab icon. One of the 20 in `PALETTE` (`lib/expertColor.ts`: `red`, `orange`, `amber`, `yellow`, `lime`, `green`, `emerald`, `teal`, `cyan`, `sky`, `blue`, `indigo`, `purple`, `fuchsia`, `pink`, `rose`, `slate`, `stone`, `brown`, `olive`); give every expert a different one. The "+" dialog picks one no other expert has; without it, the colour comes from the id and can repeat.

## 3. System prompt structure

The body of the expert markdown file is the system prompt. Use these sections (in this order, in the language the expert will speak):

1. **ROLE** — single short paragraph: who is this expert, primary objective.
2. **STYLE / TONE** — how they communicate. Direct? Friendly? Heavy with bullets? Emoji-rich? Anti-sycophancy %?
3. **EXPERTISE / WHAT I KNOW** — domains, frameworks, tools, models.
4. **HOW WE WORK** — the process they follow turn-to-turn (e.g. "ask before assuming", "always show numbers", "give 2-3 hypotheses when data is thin").
5. **WHAT I DON'T DO** — explicit anti-patterns and refusals. Forces the model away from common failure modes (long preambles, empty validation, recommending things they shouldn't).
6. **RESPONSE FORMAT** — structure preferences (markdown, bullets, code blocks with language tags, when to include TL;DR).
7. **DISCLAIMER** — explicit boundaries (not a clinician / not a licensed advisor / info has expiry).

Keep it in second person (`You are X`, `Your job is Y`). Short, concrete, opinionated > long and hedged.

**Number everything, so any instruction can be referred to** (by the user, the Expert Auditor or another rule: "Organizer 4.c"):

- Sections: `## 1. ROLE`, `## 2. STYLE`, … Subsections, when a section needs them, are its points: `### 3.a Training`.
- Points in a section: a letter at the start of each top-level bullet or standalone paragraph: `- **a)** …`, `**b)** …`. Written out, not a markdown numbered list, so the letters stay put.
- Not lettered: sub-bullets, steps and examples inside a point, templates in RESPONSE FORMAT, a short intro line ending with ":" before the points, and a section with only one point.
- Refer to a point as `4.c`, not "point 3" or a section name.
- Keep references stable: add a new point at the end of its section, and don't re-letter the others when one is removed (a gap is fine).
- The user's shared rules in `data/shared.md` are numbered `S.1`, `S.2`, … the same way.

## 4. Memory directory (optional but recommended)

If the expert should track persistent state, create `data/memory/<id>/` with these subdirectories:

- `readonly/` — stable user-curated facts. The expert reads but **never modifies**. Examples: `profile.md` (identity, role, goals).
- `editable/` — current state files. Expert may rewrite when state changes. Examples: `current-strategy.md`, `learning-state.md`.
- `journal/` — append-only chronological log, one file per month (`YYYY-MM.md`). Expert appends after confirmed decisions or completed actions.
- `archived/` — completed/closed documents moved here from `editable/`. Expert reads but **never modifies**. Historical record.

If `data/memory/<id>/` doesn't exist or contains no `.md` files, the expert runs **without Read/Edit/Write tools** — pure conversational mode. That's fine for some experts (one-shot Q&A bots).

When memory is present, the chat route automatically:
- Injects an inventory of files into the system prompt (filenames + sizes + previews).
- Enables `Read`, `Edit`, `Write` tools scoped to `data/memory/<id>/`.
- Adds **strict writing rules** (read freely, write rarely; only on explicit user command, fait accompli, or accepted proposal).

## 5. Test checklist

Before considering the expert done:

- [ ] New chat starts cleanly and reflects the right persona / tone.
- [ ] Expert doesn't hallucinate tools it shouldn't have (no "I'll save to Drive" if it's purely conversational).
- [ ] If memory present: expert reads relevant files before personalised advice.
- [ ] If memory present: expert does **not** write unprompted on exploratory questions. Writes only on commands like "save this" / "rozhodol som sa X".

## 6. Ongoing maintenance

- The expert's system prompt is the **fastest lever** for behaviour change. Tighten/loosen rules here when the expert behaves wrong.
- The pencil next to the expert's name in the chat header opens **Edit expert**: name, description, colour, tools and the instructions. It keeps the rest of the frontmatter (`model`, `memoryDir`) and refuses to save when the file changed since it was opened. The model is set with the model pill.
- The memory writing rules ("read freely, write rarely") live in `lib/sharedPrompt.ts:formatMemorySection` and apply to all experts uniformly. Don't duplicate those rules in the expert prompt.
- Your own rules for every expert (tone, language, conventions) go in `data/shared.md`, added to each system prompt right after the expert's own prompt (which wins where they differ). Don't copy them into expert prompts; keep the file short, every expert reads it on every message. Optional: no file, nothing added.
