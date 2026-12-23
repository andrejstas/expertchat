# Expert Chat

**Your own team of Claude experts that remember you.**

A finance advisor that knows your portfolio. A health coach that remembers last month's blood test. A project manager that keeps the renovation schedule. Each expert is one markdown file, and keeps its notes in plain markdown files you can read, edit and version yourself.

No API key and no per-token bill: it runs on the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI, on the Claude Pro/Max subscription you already pay for.

![A Trip Planner expert plans a Lisbon trip and saves the booking to its memory; the reply shows the diff of what it wrote](docs/screenshot.png)

## Why it's nice to use

- **Experts that remember.** Each expert has its own memory folder: stable facts, current state and a running journal. It reads freely and writes rarely, only when you decide something or ask it to.
- **You see every change.** When an expert updates its memory, the reply shows a diff of exactly what it wrote. No silent edits.
- **Experts that use your tools.** Give an expert any [MCP](https://modelcontextprotocol.io) server: your own scripts, your calendar, a local app. Each expert gets only the tools you list for it.
- **A team, not a pile of chats.** Experts pass each other messages when you ask (Job Hunter tells the FIRE Advisor about a salary offer), share one task list with you, and keep structured records in their own tables.
- **On your phone too.** The layout fits a phone screen, and over [Tailscale](https://tailscale.com) your experts go wherever you go (see [On your phone](#on-your-phone)).
- **New expert in a minute.** Click **+**, describe what you need in two sentences, and Claude drafts the expert for you to review.
- **Fast, even in long chats.** Follow-ups resume the CLI session, so the history comes from the prompt cache instead of being re-sent.
- **More than text.** Mermaid diagrams, "Add to calendar" cards, and images, PDFs and text files via drag and drop.
- **Answer in place.** Questions the expert asks are marked in its reply: click one and answer it right there. Select any other part of a reply to react to it. The answers wait by the input and go out as quotes with your message.
- **Nothing hidden.** Thinking and tool calls stream live in a collapsible strip above each reply.
- **The everyday basics.** Multiple chats per expert, ⌘K search across all of them, an archive for old chats, edit-and-resend, regenerate, up to 3 messages queued while a reply streams, per-chat effort, and per-expert model.

## Who it's for

**A good fit if you:**

- already pay for Claude Pro or Max and want more out of it than one chat window,
- come back to the same topics for months (money, health, a renovation, a job search) and are tired of explaining the background every time,
- want your notes in plain files you own, can read and keep in git, not in someone else's cloud,
- are comfortable running a Node app from a terminal and editing a markdown file.

**Not a fit if you:**

- want to share it with other people: it's for one person, with no accounts or login,
- want a hosted app you just sign into: it runs on your own computer (and from your phone over a private network),
- use the Anthropic API with a key: it runs only on the Claude Code CLI with a subscription.

## Requirements

- Node.js 22.18+ (the built-in tools run TypeScript directly and use `node:sqlite`)
- The `claude` CLI, installed and logged in with a Pro/Max subscription (`claude auth login`). `ANTHROPIC_API_KEY` is ignored on purpose, so the CLI always uses the subscription.

## Setup

```bash
git clone <this repo> expert-chat
cd expert-chat
npm install
npm run prod      # production server on http://localhost:3000
# or: npm run dev # dev server with hot reload (slower)
```

`npm run prod` builds only when there is no build yet. After code changes, run `npm run rebuild` and restart it. Experts and memory are read at runtime, so editing them needs no rebuild.

## Your data

Everything personal lives outside this repo:

```
expert-chat/
  data/              # gitignored: keep it in its own (private) git repo
    experts/<id>.md  # one file per expert
    memory/<id>/     # readonly/, editable/, journal/ markdown files
    mcp.json         # optional: your MCP servers (tools experts can use)
    db.sql           # the built-in db tool's data as text: commit this
    db.sqlite        # its working database (+ -wal, -shm): don't commit, rebuilt from db.sql
  chats/             # gitignored: chat history and attachments
```

Set `EXPERT_CHAT_DATA_DIR` to keep `data/` somewhere else. Experts get the current time in the time zone of the machine the app runs on; set `EXPERT_CHAT_TIME_ZONE` (e.g. `Europe/Berlin`) when that's not yours. The app starts with no experts; add one with the **+** button or by hand.

The app also creates `.settings.json` the first time it needs it: the expert model you pick in the UI (defaults in `lib/models.ts`). It's gitignored, so there's nothing to set up.

## Adding an expert

Create `data/experts/my-expert.md`:

```markdown
---
name: My Expert
description: What this expert helps with, in one sentence. Speaks English.
---

## ROLE

You are ...
```

For memory, create `data/memory/my-expert/` with `readonly/`, `editable/` and `journal/` subfolders. [`docs/creating-experts.md`](docs/creating-experts.md) is the full guide: naming, prompt structure, memory layout and a test checklist.

## Built-in tools

Four tools ship with the app. Every expert has `mail` and `tasks`; an expert gets `db` or `experts` by listing it in its frontmatter (`tools: [db]`).

**Mailbox (`mail`).** When you ask (or approve its draft), an expert sends a message to one or more other experts, e.g. Job Hunter tells the FIRE Advisor about a salary offer. The recipient gets it with your next message in its chat, takes it into account, and the message shows as a small card above its reply. Experts don't wake each other up: a message waits until you talk to the recipient. Open a new chat with an expert that has unread mail and the app sends "Check your mailbox" for you, so it reads the mail and tells you what it means; in a chat that's already going, a bar above the input does the same on a click. A badge next to an expert shows unread mail; the envelope next to Search opens all messages (who sent what to whom, who has read it), and only you can delete them.

**Tasks (`tasks`).** One task list for you and every expert. An expert adds or changes a task when you ask or approve it (e.g. Job Hunter adds "send the CV by Friday"), and a small card under its reply shows what changed. The checkbox button next to the mailbox opens the list: overdue, today, high priority, the rest, and what you finished in the last week. Tick a task off (with Undo), add one by hand, or click it to edit the title, notes, status, priority, due date or estimate. The badge counts what's due today or overdue. Experts can't delete tasks; you can, in the list.

**Database (`db`).** An expert keeps structured records (contacts, measurements, a reading list…) in its own tables. It designs the tables itself, but always shows you the structure first (columns, types, allowed values) and creates or changes a table only after you approve it. Tables are private to that expert until you ask it to share one: other experts can then read it, or read it and add records, changing only the ones they added. Experts reach tables only through the tool, never with raw SQL. You can see an expert's own tables under **DB** in the right panel (100 records per page) and edit a record by clicking it.

The tables, the mailbox and the tasks all live in `data/db.sqlite`. After every change the app rewrites `data/db.sql`, a plain-text copy of the whole database (one line per record), so it fits your data repo with readable diffs. Commit `db.sql` and ignore `db.sqlite*`: when `db.sqlite` is missing, for example after cloning `data/` on another machine, it's rebuilt from `db.sql` automatically.

**Expert review (`experts`).** For an auditor expert (e.g. *Expert Auditor*): it reads every expert's prompt, its memory, the guide in `docs/creating-experts.md` and the rules the app adds to every prompt, looks for contradictions, duplicates and inconsistencies, and proposes concrete edits: to another expert's prompt text or description (never its own, never tools or model), to the current facts in another expert's memory, or to your shared rules. It can't write any of them itself: a card under its reply shows the exact diff, and the app writes the changes only when you click Approve (and refuses if a file changed in the meantime). The next time you write to it, it learns what you approved or rejected.

## Your own tools (MCP)

Experts can use any [MCP](https://modelcontextprotocol.io) server: your own scripts, local apps, remote services. Nothing is wired in by default, and without `data/mcp.json` experts have only the built-in tools.

1. List your servers in `data/mcp.json`, in the same format as Claude Code's `.mcp.json` (see [`mcp.example.json`](mcp.example.json)). Use absolute paths.
2. Give an expert the servers it should use, by name, in its frontmatter: `tools: [my-tools]`. Each expert gets only what it lists.

Changes apply from the next message, no restart. Local (stdio) servers get the calling expert's id in the `EXPERT_CHAT_EXPERT_ID` environment variable.

## Shared rules

Rules you want every expert to follow (tone, language, how to write dates…) go in `data/shared.md`. The app adds them to every expert's prompt, right after its own (which wins where they differ), on every message, so an edit applies without a restart. No file, nothing added.

## On your phone

On a phone the sidebar opens as a drawer, the memory panel covers the chat, and Enter on the touch keyboard adds a new line (send with the button). In Safari, **Add to Home Screen** opens it like an app.

The easiest way to reach it is [Tailscale](https://tailscale.com) on both devices. On the computer that runs the app:

```bash
tailscale serve --bg 3000
```

Then open `https://<machine>.<tailnet>.ts.net` on the phone. Any other private network works too: list the name or IP address you open the app by in `EXPERT_CHAT_ALLOWED_HOSTS` (comma-separated), because the app answers only to `localhost` and `*.ts.net` by default.

### In the Claude app

To talk to an expert from the Claude app instead (Code tab), click the phone button in the chat's header: the chat goes on in Claude Code with [Remote Control](https://code.claude.com/docs/en/remote-control) on the computer (a new chat starts a new conversation), and the button gives you the link. It stops after 4 hours without activity, or with Stop. The button needs `tmux`. The same from a terminal:

```bash
npm run expert -- <expert id>                    # a new conversation with the expert's prompt and memory
npm run expert -- <expert id> --chat <chat id>   # a copy of one of its chats, the chat itself stays as it is
```

From a terminal the conversation runs as long as the terminal is open (`tmux` helps); with `--chat`, type `/remote-control` once it has started, so the phone gets the chat's history. Edits to the expert's memory are allowed, anything else Claude Code asks about; the app's tools (mail, tasks, your MCP servers) aren't there.

The app has no login: anyone who can reach it can read and use your experts. Keep it on your private network, never on the public internet (so no `tailscale funnel`).

## Security

Experts run `claude` with `--permission-mode dontAsk`, which refuses every tool call the app didn't allow: `WebFetch` and `WebSearch`, reading and writing the expert's own memory folder, reading this chat's attachments, and the tools of the MCP servers its `tools:` names from `data/mcp.json` (all of them, without asking). Nothing else on your disk is readable or writable, not even the app's own folder, and there is no shell tool. MCP servers from your claude.ai account are disabled.

The memory folder is where experts are told to work, not a sandbox: `Read`/`Edit`/`Write` can reach any file the server process can, and web fetches can reach any URL. Run it in a VM or container that only holds what the experts may see.

The app itself has no login, so never expose it to the internet; reach it from other devices only over a private network (see [On your phone](#on-your-phone)). It does guard against the browser you use it in: a request that changes anything is refused when it comes from another web page (otherwise any open page could send a message to an expert), and every request is refused unless it's addressed to `localhost`, a `*.ts.net` name or a host in `EXPERT_CHAT_ALLOWED_HOSTS` (so a site can't re-point its own domain at your machine and read your chats).

## Docs

- [`docs/creating-experts.md`](docs/creating-experts.md): how to write an expert
- [`CLAUDE.md`](CLAUDE.md): notes for Claude Code when working on this repo

## License

[MIT](LICENSE)
