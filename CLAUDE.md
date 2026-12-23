# expert-chat — project notes for Claude

This is a personal Next.js chat app that talks to Claude via the `claude` CLI subprocess (uses the user's Max subscription, not the API key). Local-only — runs on `localhost:3000` from this dir.

## Read first

- **`docs/creating-experts.md`** — authoritative guide for creating / modifying experts.
- **`decisions.md`** (local only, gitignored; may be missing) — log of major architectural choices with rationale (auth, memory layout, attachments, Mermaid, etc.). Read this before second-guessing a non-obvious design choice.

## When the user asks to create or modify an expert

**Before doing anything**, read `docs/creating-experts.md`. It is the authoritative guide for:

- Expert id naming
- Frontmatter format (`name`, `description`, optional `model` / `memoryDir`)
- System prompt structure (ROLE → STYLE → EXPERTISE → HOW WE WORK → WHAT I DON'T DO → FORMAT → DISCLAIMER)
- Memory directory layout (`readonly/`, `editable/`, `journal/`)
- Avatar and colour assignment
- Test checklist

Don't skip. The doc captures conventions that have evolved through several iterations and aren't obvious from reading the codebase alone.

## Project layout (high level)

```
app/
  api/
    chat/                 # streaming chat endpoint (NDJSON: text, thinking_delta, tool_use, tool_result, error)
    chats/                # CRUD for saved chats (per-expert)
      list, get, create, append, edit, rename, delete, search, effort, archive
    experts/              # expert listing; draft (Claude writes prompt from a brief), create; edit (GET fields + file hash, PUT with hash: 409 when changed meanwhile)
    memory/
      list, file, search  # memory inventory + per-file GET/PUT (archived/* refused; readonly/* editable by the user) + full-text search
    db/
      tables, rows        # an expert's own db tables; rows: GET a page of 100, PATCH one row (user edits)
    mail/                 # mailbox for the user: GET all messages, DELETE one; summary: unread per expert + new since last look
    tasks/                # task list for the user: GET open + done in the last 7 days, POST add, PATCH edit, DELETE; summary?today=: due count
    remote/               # GET/POST/DELETE ?expertId=&chatId=: the chat's Claude app session (lib/remoteSessions.ts)
    settings/             # GET/PATCH global settings (expert model, chime)
    attachments/
      upload, raw         # multipart upload + path-restricted file serving
    expert-icon/[id]/     # per-expert favicon SVG (expert colour + initials)
  layout.tsx, globals.css, apple-icon.svg
  manifest.ts             # web app manifest; scope "/" keeps every chat inside the iPhone home-screen app
  (chat)/layout.tsx     # renders ChatPanel, so it stays mounted across chat/expert URLs
  (chat)/page.tsx, (chat)/home/page.tsx, (chat)/c/[expertId]/[[...rest]]/page.tsx  # render nothing; the last one's generateMetadata sets tab title + favicon per expert
middleware.ts             # refuses unknown Host headers and cross-site writes (the app has no login)
public/icon.svg           # default favicon (not app/icon.svg — file-based icons override per-page metadata)

components/
  ChatPanel.tsx           # main chat UI (state machine for messages, edits, attachments, ⌘K)
  ExpertSidebar.tsx       # left sidebar with experts + chat list (footer: link to claude.ai usage)
  useSwipeToClose.ts      # phone drawer: swipe left to close (panel follows the finger, styles set directly)
  MemoryPanel.tsx         # right resizable panel: Memory | DB toggle; memory files, search + inline editor
  DbView.tsx              # DB side of that panel: the expert's own tables, 100 rows per page, row edit form
  highlight.tsx           # <mark>s query matches (⌘K palette + memory search)
  Message.tsx             # one chat bubble (memoised); routes ```ics / ```mermaid to special blocks
  Replies.tsx             # answers to parts of a reply: ⟦question⟧ marks, editor, chips by the input, quotes in the user's bubble
  MessageActivity.tsx     # collapsible thinking + tool input/result strip above assistant bubbles
  IcsBlock.tsx            # renders ```ics blocks as "Add to Calendar" cards
  MermaidBlock.tsx        # renders ```mermaid blocks as SVG (lazy-loaded)
  ExpertAvatar.tsx        # DiceBear lorelei avatar on the expert's colour, initials fallback
  ExpertColors.tsx        # context: each expert's `color:` by id (from ChatPanel), useExpertColors()
  SearchPalette.tsx       # ⌘K full-text search across all chats
  MailView.tsx            # mailbox view in the main area (envelope button in the sidebar): all messages, read state, delete
  MailCard.tsx            # "N messages from …" card above a reply: the mail delivered with the user's message
  TasksView.tsx           # Tasks view in the main area (checkbox button next to the mailbox): grouped list, done + undo, add, inline edit
  TasksCard.tsx           # "Tasks" card under a reply: tasks the expert added or changed in it
  ProposalsCard.tsx       # "Proposed changes" card under a reply: what its tools proposed (diffs), Approve / Reject for all of it
  HomeView.tsx            # /home (the logo in the sidebar): every expert as a card; covers the open chat like the archive
  ArchiveView.tsx         # one expert's archived chats in the main area (archive button next to "+" in the sidebar): open, restore
  RemoteButton.tsx        # phone button in the chat header: start/stop the chat's Claude app session, link to it
  ModelPill.tsx           # model dropdown (preset list + custom id input)
  ChangesList.tsx         # "Memory changes" card under a reply: per-file +/− rows, click for the diff (bare: rows only, for ProposalsCard)
  NewExpertDialog.tsx     # "+" next to Experts: brief → Claude draft → review → create
  EditExpertDialog.tsx    # pencil next to the expert's name in the chat header: name, description, colour, tools, instructions

lib/
  claude-cli.ts           # spawns `claude -p` (stream-json mode, with --strict-mcp-config)
  experts.ts              # loadExpert, listExperts, loadMemoryInventory; readExpertForEdit / updateExpert (rewrites the edited frontmatter fields, keeps the rest)
  chats.ts                # multi-chat persistence (jsonl per chat) + per-chat effort
  attachments.ts          # save/delete attachments under chats/<expert>/<chatId>.attachments/
  expertColor.ts          # palette (20 colours, violet excluded; brown/olive defined in tailwind.config.ts): frontmatter `color:`, else derived from the id
  models.ts               # model dropdown options + defaults (client-safe)
  expertId.ts             # expert id validation + slugify (client-safe)
  settings.ts             # .settings.json read/write
  dataDir.ts              # DATA_DIR / EXPERTS_DIR / MEMORY_DIR (default ./data)
  memoryDiff.ts           # snapshot an expert's memory dir + line diff into hunks (server-only)
  mcp.ts                  # built-in + data/mcp.json servers → per-expert --mcp-config (+ session key)
  db.ts                   # the app's read/edit access to data/db.sqlite for the DB panel (rewrites db.sql after an edit)
  mailbox.ts              # the app's side of the mailbox: unread for an expert, mark read, list/delete for the user
  proposals.ts            # the app's side of proposals: one Applier per kind (file: only targets the experts tool may propose), view with diff, decide, report decisions back
  tasks.ts                # the app's side of the task list: the user's view, add/edit/delete, due count; merges tasks tool results for the reply card
  expertSession.ts        # an expert in Claude Code with Remote Control: claude args + cwd (the app's limits, locked in every mode); plain-Node runnable
  remoteSessions.ts       # the "Continue in the Claude app" sessions: run in tmux (`-L expert-chat`), Remote Control turned on by typing `/remote-control` (only that brings a resumed chat's history to the phone), URL read from the screen, one per chat, stopped after 4 h without screen output
  memoryInventory.ts      # loadMemoryInventory (files + previews), runnable by plain Node for scripts/expert-session.ts
  sharedPrompt.ts         # what the app adds to every expert's prompt (diagrams, .ics, other experts, memory rules, time, mail); TIME_ZONE (EXPERT_CHAT_TIME_ZONE, else the machine's); no "@/" imports

mcp/db/server.ts          # built-in "db" MCP server (node:sqlite, run as .ts by Node's type stripping)
mcp/db/dump.ts            # data/db.sql text dump: written after every write, restore when db.sqlite is missing
mcp/db/instructions.ts    # the db tool's instructions for the model (tables, sharing)
mcp/mail/server.ts        # built-in "mail" MCP server, every expert gets it: send_message, list_messages
mcp/mail/instructions.ts  # the mail tool's instructions for the model
mcp/tasks/schema.ts       # the _tasks table and its rules (validation, done_at, order), shared by the tasks server and lib/tasks.ts
mcp/tasks/server.ts       # built-in "tasks" MCP server, every expert gets it: list_tasks, add_task, update_task
mcp/tasks/instructions.ts # the tasks tool's instructions for the model
mcp/experts/server.ts     # built-in "experts" MCP server for the Expert Auditor: read experts, shared rules, guide, memory; proposes edit_expert, edit_memory / add_memory_file, edit_shared
mcp/proposals/store.ts    # proposals any tool can make: store, fingerprint, decide (all or none), the built-in kind "file"
  types.ts

docs/creating-experts.md  # the expert guide (also fed to the draft endpoint)
data/                     # personal data, its own git repo, gitignored here (EXPERT_CHAT_DATA_DIR overrides)
  experts/<id>.md         # one file per expert (frontmatter + system prompt body)
  memory/<id>/            # optional: readonly/, editable/, journal/ markdown files
test-data/                # demo experts for testing (the README screenshot's), gitignored: EXPERT_CHAT_DATA_DIR=test-data
chats/<id>/               # auto-created: <chatId>.jsonl + .attachments/ per chat (gitignored)
```

## Important conventions

- **`middleware.ts` is the app's only access control.** No login, and `/api/chat` runs an expert with file and web tools, so any web page open in the user's browser could otherwise POST to it (a `text/plain` fetch needs no CORS preflight). It refuses non-GET requests unless `Sec-Fetch-Site` is `same-origin`/`none` (or, without it, `Origin` matches the host), and every request whose `Host` isn't `localhost`, `127.0.0.1`, `[::1]`, `*.ts.net` or in `EXPERT_CHAT_ALLOWED_HOSTS` (DNS rebinding). Keep new routes behind it; don't add `Access-Control-Allow-*` headers. Routes still validate their input: the chat route accepts attachment paths only inside that chat's own `.attachments/` folder, because each one opens its folder to the model's `Read`.
- **No `@anthropic-ai/sdk` calls.** Everything goes through `claude` CLI subprocess (this is what makes it Max-billed instead of API-billed). `lib/claude-cli.ts:spawnEnv` strips `ANTHROPIC_API_KEY` before spawn so the CLI uses OAuth.
- **MCP only from `data/mcp.json`, per expert.** `--strict-mcp-config` keeps out the user's claude.ai integrations (Gmail/Drive/Calendar). An expert's `tools: [...]` frontmatter picks servers from `data/mcp.json` (Claude Code `.mcp.json` format); the chat route passes them via `--mcp-config` and stdio servers get `EXPERT_CHAT_EXPERT_ID`. The app must stay tool-agnostic: nothing in it may know about specific servers (dashboard, browser…), and no `mcp.json` = only the built-in servers (`mail` and `tasks` for everyone, `db` / `experts` when listed).
- **Built-in `db` tool** (`mcp/db/server.ts`, registered in `lib/mcp.ts`, not in `mcp.json`): tables owned by one expert, stored as `"<expert>__<table>"` in `data/db.sqlite` and listed in `_tables`. Ownership comes from `EXPERT_CHAT_EXPERT_ID`, never from the model. No raw SQL: names are checked against `_tables` / `PRAGMA table_info`, values are bound. STRICT tables; `id`, `created_at`, `updated_at`, `created_by` are set by the server. Sharing: `_tables.access` is `none` (default) / `read` / `insert`, set by the owner with `set_access` when the user asks; others name the table `owner.table`, see the list in the server instructions, and on an `insert` table may change or delete only rows they added (`created_by`). The table-design guide lives in the server's MCP `instructions` (they reach the model despite `--system-prompt-file`), not in expert prompts: the user approves every table structure (expert proposes, waits, creates in a later turn), also restated in the `create_table` / `add_column` descriptions. Keep it self-contained (no `@/` imports, relative imports with the `.ts` extension): Node runs it directly. After every write it rewrites `data/db.sql` (under SQLite's write lock, so concurrent experts can't leave an older dump); that text dump is what goes to the data repo, `db.sqlite*` are gitignored there, and a missing `db.sqlite` is rebuilt from it on server start.
- **Mailbox:** the built-in `mail` tool (`mcp/mail/server.ts`), which every expert gets without listing it (`ALWAYS_ON` in `lib/mcp.ts`). Stored in `data/db.sqlite` next to the db tool's tables (`_messages`, `_message_recipients` with `read_at` per recipient), so it's in `db.sql` too; the db and mail servers start together, so restoring a missing `db.sqlite` from the dump goes through a temp file linked into place, and both retry the switch to WAL (`openDatabase` in `mcp/db/dump.ts`). `send_message` (to other experts, listed in the server instructions from `EXPERT_CHAT_EXPERTS_DIR`; only when the user asked or approved the draft) and `list_messages` (inbox, and their own sent messages with read state). Delivery is the chat route's job: unread messages go into the user prompt as "New messages from other experts"; after a clean reply they're marked read and streamed as a `mail` event, which the client saves on the reply (`mail` on the assistant line, shown by `MailCard`, included in the fallback transcript). A failed or stopped turn leaves them unread, so they come again. Experts can't delete messages; the user deletes them in the mailbox view. Delivery happens only when the user writes to the recipient, so experts can't trigger each other. A new, empty chat of an expert with unread mail sends "Check your mailbox" by itself (once per chat, `MAILBOX_MESSAGE` in `ChatPanel`), and a bar above the input sends it in a chat with messages: an ordinary user message, so delivery is the same. The route keeps the messages a turn is delivering in `mailInFlight`, so a second turn of that expert at the same time (another chat or device) doesn't deliver them twice.
- **Tasks:** the built-in `tasks` tool (`mcp/tasks/server.ts`), which every expert gets (`ALWAYS_ON`), and the Tasks view. One table `_tasks` in `data/db.sqlite` (so in `db.sql`), not reachable through the db tool; rules in `mcp/tasks/schema.ts`, used by both the server and `lib/tasks.ts`: fixed fields (status todo/doing/done/cancelled, priority high/medium/low, `due_date` YYYY-MM-DD, optional `estimate_min`), `created_by` is the expert id from `EXPERT_CHAT_EXPERT_ID` or `user`, `done_at` follows the status, ids are AUTOINCREMENT so a deleted task's id isn't reused (calendar notes refer to `task #<id>`). Experts list, add and change any task (only when the user asked or approved, per the instructions); only the user deletes. The chat route turns successful `add_task` / `update_task` results into a `tasks` event (merged per task by `addTaskChange`), saved as `tasks` on the reply and shown by `TasksCard`. "Today" is the browser's date: the view groups client-side and the badge passes `?today=`.
- **Built-in `experts` tool** (`mcp/experts/server.ts`, for the Expert Auditor expert): reads every expert's file, `docs/creating-experts.md`, experts' memory (listed files only) and the shared rules, built from `lib/sharedPrompt.ts` and `mcp/db/instructions.ts`, so what the auditor reads is what experts get. Its changes are proposals (kind `file`, see below), never writes: `edit_shared` for `data/shared.md`; `edit_expert` for another expert's prompt text (exact, unique replacements) or `description`, never the caller's own file or any other frontmatter (tools, model, memoryDir), checked by re-parsing; `edit_memory` (exact, unique replacements) and `add_memory_file` (new file, never overwrites) only for another expert's `editable/` memory: `readonly/` is the user's, `journal/` a record, `archived/` closed, and its own memory the auditor changes with Edit/Write. One server process is one reply, so further changes to a file in that reply join its still-pending proposal.
- **Proposals: the user's approval, enforced by the server.** A tool that must not act on its own stores a proposal (`mcp/proposals/store.ts`: kind, title, payload, fingerprint = hash of all three) in `chats/.proposals/` (`EXPERT_CHAT_PROPOSALS_DIR`) and returns `{"proposal": "<id>"}`. The chat route picks that up from any MCP tool result (only the expert's own proposals), streams a `proposals` event, saves the ids as `proposals` on the reply, and attaches the chat to each proposal. `ProposalsCard` shows them as the server stored them (diff for `file`) with Approve / Reject for all; `/api/proposals` (behind the middleware) carries them out only if every one is pending, carries the fingerprint the card showed, has an Applier in `lib/proposals.ts`, is allowed by it and isn't outdated (kind `file`: the file is the version it was made from; targets only another expert's file, `editable/` memory or `data/shared.md`). The decisions go into the next user message (`formatDecisions`) and are marked told after a clean reply, like mail. A new kind = the tool stores proposals of that kind + an Applier in `lib/proposals.ts`. An expert whose tools can drive a browser could click Approve itself: never give one to an expert that makes proposals.
- **The MCP key is part of the session check.** `ChatSession.tools` stores the hash of the expert's MCP config; a mismatch starts a new session. Resuming a CLI session after a tool was removed makes the model return an empty reply.
- **Shared rules:** `data/shared.md` (optional, the user's own rules for every expert) is read on every turn and appended to each system prompt right after the expert's own prompt, before the app's sections, with "Where your own instructions above differ, they take precedence." The new-expert draft gets it too, so drafts don't repeat it. The Expert Auditor sees it in `read_shared_rules` and changes it with `edit_shared` (after approval). App-feature sections (diagrams, .ics, memory rules) stay in code.
- **Memory writing rules** live in `lib/sharedPrompt.ts:formatMemorySection`. They tell experts: read freely, write rarely. Don't duplicate these in expert prompts.
- **Models are set in the UI**, not in code: the model pill in the chat header (all experts). Stored in `.settings.json` (gitignored) via `/api/settings`; defaults and the dropdown list live in `lib/models.ts`. An expert's `model:` frontmatter overrides the global choice (its pill then becomes read-only). Don't hardcode model ids in expert files.
- **Per-chat effort** is stored in the chat's JSONL meta line and passed to `--effort`. Default is `high` (a new chat stores it; older chats keep theirs).
- **Tools wired**: `WebFetch` and `WebSearch` are always on for every expert. `Read` / `Edit` / `Write` are enabled when the expert has memory **or** when the user has attached files in this chat. MCP tools come from the expert's `tools:` (see above).
- **Permissions are enforced by the CLI, not the prompt.** `claude` runs with `--permission-mode dontAsk` and `--allowedTools` from `permissionRules` in `lib/claude-cli.ts`: `Read`+`Edit` (Edit covers Write) on the expert's memory folder, `Read` on this chat's attachments folder, the web tools, `mcp__<server>` per MCP server; every other call is refused. Never go back to `bypassPermissions`: with it `--add-dir` is no limit and an expert can write anywhere. The CLI's working directory is an empty `$TMPDIR/expert-chat-cli` (not the app folder, which holds `.env`); keep that path stable, the CLI looks up resumable sessions by it.
- **Attachments use Path A (Read-tool transport).** Files saved under `chats/<expert>/<chatId>.attachments/`. The chat route allows `Read` on that directory and appends `[attached image: /path]` hints to the prompt; the model uses the `Read` tool to load them. We do *not* use `--input-format stream-json` to pass content blocks. HEIC/HEIF (Mac/iPhone photos) is converted to JPEG on upload (`heic-convert`, kept out of the bundle via `serverExternalPackages`), because neither the Read tool nor Chrome can show HEIC.
- **Answers to parts of a reply.** `QUESTIONS_SECTION` (`lib/sharedPrompt.ts`, every expert) has experts wrap questions for the user in `⟦ ⟧`; `Message` turns them into marks (`markQuestions`: a link to `#reply`, rendered as a button). Clicking a mark, or selecting any text in a reply and clicking "Reply", opens an editor; saved answers wait as chips by the input (localStorage per chat) and go out before the typed text as Markdown quotes (`> quote` + answer), so the route and the model get an ordinary user message. Anchors are found again by text (`findTextRange`, whitespace ignored) and painted with the CSS Custom Highlight API, so the memoised markdown never re-renders for them. Click handling is delegated from the messages container (`data-msg`, `data-reply-root`, `data-reply-mark`, `data-quote`).
- **Mermaid + iCal are universal.** The chat route injects ```mermaid``` and ```ics``` instructions (`lib/sharedPrompt.ts`) into every system prompt. Don't put them in individual expert prompts.
- **Message queue (client-only, max 3).** Sending while a reply streams puts the message in `queue` in `ChatPanel`; an effect sends the next one when `busy` turns false, so it always runs with fresh `messages`. Stop and switching chat/expert put queued text and files back into the input. Not persisted.
- **One ChatPanel for every chat URL.** It lives in `app/(chat)/layout.tsx` and follows the URL (`usePathname`), so switching chat or expert only loads that chat, not the sidebar and everything else. A reply streaming when the user opens another chat is detached (`streamRef` in `ChatPanel`): it keeps streaming and is saved to its own chat, but no longer updates the screen or holds `busy`.
- **Stop button = `AbortController`.** Client `fetch` aborts → `req.signal` propagates to `streamClaudeChat` → server `SIGTERM`s the spawned `claude` proc. Partial output is preserved.
- **Chats resume a CLI session.** After a clean turn the chat route saves `chats/<expert>/<chatId>.session.json` (session id + message count + fingerprint of the messages). The next turn `--resume`s it and sends only the new message, so history comes from prompt cache. If the messages no longer match (edit, abort, error) or the session is gone, it falls back to the full-transcript prompt and starts a new session. `--resume` keeps the system prompt the session started with (a new `--system-prompt-file` is ignored), so the session also stores a hash of the expert's own prompt and `data/shared.md` (`ChatSession.prompt`): editing either starts a new session once. The memory inventory and the other-experts list aren't in that hash, so they're stale in a resumed chat until it starts a new session.
- **Streaming renders are batched per animation frame** (`createFrameBatcher` in `ChatPanel.tsx`). Don't go back to one `setMessages` per token — the streaming bubble re-parses its whole markdown on every render.
- **Per-expert browser tabs.** Tab title = expert name and favicon = `/api/expert-icon/<id>` via `generateMetadata`. Next leaves the previous page's icon `<link>` in `<head>` on client navigation, so `ChatPanel` re-points all icon links at the selected expert.
- **Memory diffs are persisted, activity is not.** The chat route snapshots the expert's memory dir before the turn; after each successful Edit/Write it streams a `changes` event (diff vs. that snapshot). The client keeps the latest one on the reply and saves it as `changes` on the assistant message line, so diffs survive reloads. Not part of the session fingerprint or the transcript.
- **Activity (thinking + tool calls) is live-only — never persisted.** Keeps JSONL chat files small.
- **Archived chats** keep `archivedAt` in the JSONL meta line: left out of the sidebar list (and of the default chat picked when opening an expert), listed in `ArchiveView` at `/c/<expert>/archived` (a URL of its own, so Back works; it covers the open chat without leaving it, so a streaming reply goes on), still found by ⌘K. The archive button in the chat header toggles it; the chat stays open with an "Archived" line under the messages. A user message (append or edit/resend) clears it, so writing to an archived chat brings it back.
- **Chat history JSONL** files live at `chats/<expert>/<chatId>.jsonl` with a meta line followed by message lines. Pure append after first user message (which updates the auto-derived title).
- **Tailwind content paths include `lib/**`** because `lib/expertColor.ts` declares dynamic colour classes as string literals — without scanning `lib/`, JIT prunes them and per-expert colours disappear.
- **`Message` is `React.memo`-wrapped** with a custom comparator that ignores callback identity. Without this, every keystroke in the input re-renders all bubbles (ReactMarkdown re-parsing) and typing visibly lags in long chats.

## Commands

- `npm run prod` — the everyday way to run it: production server on port 3000, built into `.next-prod` only when there is no build yet. Code edits show up after `npm run rebuild` (the Rebuild button in the Dev dashboard) and a restart (experts/memory are read at runtime, no rebuild needed).
- `npm run dev` — dev server on port 3000 (hot reload, much slower). Both use port 3000; `npm run prod` stops a running dev server first.
- `npm run expert -- <id> [--chat <chatId>]` — the expert in Claude Code with Remote Control, to go on in the Claude app; the phone button in the chat header does the same in the background (`lib/expertSession.ts` builds both): its prompt, `data/shared.md` and memory section through `--system-prompt-file`, cwd = the app's CLI folder (already trusted, so Claude Code doesn't stop to ask), memory via `--add-dir`; the app's limits (`--tools`, `dontAsk` + `permissionRules`, `--strict-mcp-config`) plus `--settings` that hold in every mode, because Shift+Tab or the phone can switch it (auto and bypass off, reads and writes outside the working directories blocked); with `--chat` a `--fork-session` of the chat's CLI session, run from the app's CLI cwd. `lib/expertSession.ts` is plain Node too, so it imports only Node-runnable modules (`.ts` extensions, no `@/`).
- `npx tsc --noEmit` — type check (no build artifacts).
- `npm test` — all tests, via Node's built-in runner (`node --test` finds `*.test.mjs` / `*.test.ts` anywhere outside `node_modules`). Today: `mcp/db/*.test.mjs` (the db server's rules: ownership, sharing, no raw SQL, typing, paging, dump and restore), `mcp/mail/server.test.mjs` (who sees which message, read state, restore with both servers starting at once), `mcp/tasks/server.test.mjs` (task rules, created_by, done_at, order, restore next to the mail server) and `mcp/experts/server.test.mjs` (the experts tool: reading, proposal limits, merging per reply, approval: fingerprint, outdated, all or none), against throwaway files; run them after any change to `mcp/`. New tests: name them `*.test.mjs` or `*.test.ts` and use `node:test`.

## Don't

- Don't add features beyond what the user asks for. The user has strong opinions about UI density and visual style and wants minimum scope.
- Don't claim "feature X is done" without checking it actually compiles and the dev server is happy. The Bash tool can curl `http://localhost:3000` to confirm.
- **Two repos.** This repo is the shareable app: never commit anything from `data/` (experts, memory) or `chats/`. `data/` is a separate personal git repo — commit expert/memory changes there.
- Don't put chat history in `memory/`. Memory is for user-visible facts the expert reads; chats live in their own top-level `chats/` folder (gitignored).
