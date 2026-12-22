// What the app adds to every expert's prompt: the sections appended to the system prompt
// (diagrams, calendar events, other experts, memory rules) and to each user message
// (current time, new mail). Shared by the chat route and the built-in "experts" tool
// (mcp/experts/server.ts), which shows them to the Expert Auditor, so keep it free of
// "@/" imports: Node runs it directly.
import fs from "node:fs";
import type { ChatMessage, ExpertConfig, MailMessage, MemoryFile } from "./types.ts";

function resolveTimeZone(): string {
  const configured = process.env.EXPERT_CHAT_TIME_ZONE?.trim();
  const tz = configured || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return tz;
  } catch {
    console.warn(`[time] unknown time zone "${tz}", using UTC`);
    return "UTC";
  }
}

export const TIME_ZONE = resolveTimeZone();

// YYYY-MM-DD and HH:MM in TIME_ZONE.
function localParts(d: Date): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

// data/shared.md: the user's own rules for every expert, read on every turn so edits
// apply without a rebuild. Missing or empty adds nothing.
export function readSharedRules(file: string): string {
  try {
    return fs.readFileSync(file, "utf-8").trim();
  } catch {
    return "";
  }
}

export function formatSharedRulesSection(rules: string): string {
  return rules ? `# Shared rules for all experts\n\nWhere your own instructions above differ, they take precedence.\n\n${rules}` : "";
}

export const DIAGRAMS_SECTION = `# Diagrams\n\nWhen a visual would clarify your answer (project timelines, decision flowcharts, sequence of steps, dependencies, simple architecture, mind maps), output a \`mermaid\` code block. The UI renders it as a diagram inline.\n\nSupported diagram kinds (use the right one for the question):\n\n- **flowchart** — branching logic, decisions, simple architecture\n  \`\`\`mermaid\n  flowchart LR\n      A[User asks] --> B{Has memory?}\n      B -->|yes| C[Read files]\n      B -->|no| D[Pure chat]\n      C --> E[Reply]\n      D --> E\n  \`\`\`\n- **gantt** — schedules, project timelines, milestones\n  \`\`\`mermaid\n  gantt\n      title Project plan\n      dateFormat YYYY-MM-DD\n      section Phase 1\n        Order kitchen :a1, 2026-05-08, 4w\n        Painting      :after a1, 2w\n      section Phase 2\n        Final cleanup :2026-06-15, 1w\n  \`\`\`\n- **sequenceDiagram** — interactions between actors / systems\n  \`\`\`mermaid\n  sequenceDiagram\n      User->>Server: send message\n      Server->>Claude: spawn -p\n      Claude-->>Server: stream tokens\n      Server-->>User: NDJSON\n  \`\`\`\n- **mindmap** — hierarchical concept breakdown\n  \`\`\`mermaid\n  mindmap\n    root((AI))\n      Models\n        Claude\n        GPT\n      Techniques\n        Prompting\n        RAG\n        Agents\n  \`\`\`\n\nRules:\n- Don't ask permission to draw — if the answer benefits from a visual, draw it.\n- Use \`flowchart LR\` (left-right) for most flowcharts; \`flowchart TD\` only when the tree is naturally vertical.\n- For dates in gantt use \`YYYY-MM-DD\`. Use today's date as the baseline if unspecified.\n- Don't replace prose entirely — pair the diagram with a 1-3 sentence summary.\n\n`;

export const QUESTIONS_SECTION = `# Questions for the user

When you ask the user something you need answered, wrap the question in ⟦ ⟧, e.g. ⟦Who on the team owns the dashboard?⟧. The UI marks it so the user can answer it right there. Only real questions to the user, one sentence each, never inside code blocks, tables or diagrams; rhetorical questions stay plain text.

The user may also answer one of your questions or react to any part of your reply by quoting it. Those parts of their message come as a Markdown quote of your text followed by their answer:

> quoted text from your reply
their answer

Read each answer as being about the quoted text. The rest of the message is written as usual.`;

export const CALENDAR_SECTION = `# Calendar events\n\nIf the user asks for a reminder, scheduled event, follow-up, deadline, or appointment, output an iCal (\`ics\`) code block. The UI will render it with an **Add to Calendar** button that triggers macOS Calendar import.\n\nFormat:\n\n\`\`\`ics\nBEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Expert Chat//EN\nBEGIN:VEVENT\nUID:<unique-id>@expertchat\nDTSTAMP:<NOW UTC, YYYYMMDDTHHMMSSZ>\nDTSTART:<EVENT START UTC>\nDTEND:<EVENT END UTC>\nSUMMARY:<short title>\nDESCRIPTION:<longer description, escape commas with \\\\,>\nBEGIN:VALARM\nACTION:DISPLAY\nDESCRIPTION:<reminder text>\nTRIGGER:-PT15M\nEND:VALARM\nEND:VEVENT\nEND:VCALENDAR\n\`\`\`\n\nRules:\n- If you have a tool that writes to the user's calendar, follow that tool's rules instead of producing an ics block.\n- All times in UTC (\`YYYYMMDDTHHMMSSZ\`). Convert from the user's local time with the UTC offset given under Current time.\n- Always include UID, DTSTAMP, DTSTART, DTEND, SUMMARY.\n- Add VALARM with TRIGGER:-PT15M (15 min before) by default — user can adjust.\n- Don't ask permission to use this format — if the request is calendar-shaped, just produce it.`;

export function formatOtherExpertsSection(others: ExpertConfig[]): string {
  const lines = others.map((e) => `- **${e.name}** — ${e.description}`);
  return `# Other experts available in this app

The user can also chat with these experts. If their question fits another expert's domain better than yours, suggest the handoff naturally (e.g. "this is more of a question for the FIRE Advisor — try asking them"). Don't redirect for things in your own wheelhouse; only suggest a handoff when the other expert is clearly a better fit.

${lines.join("\n")}`;
}

export function formatCurrentTimeSection(): string {
  const now = new Date();
  const { date, time } = localParts(now);
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, weekday: "long" }).format(now);
  // "GMT+1", "GMT-3:30", or "GMT" for UTC itself.
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, timeZoneName: "shortOffset" })
    .formatToParts(now)
    .find((p) => p.type === "timeZoneName")?.value.replace("GMT", "UTC") ?? "UTC";
  const utcTime = now.toISOString().slice(0, 16).replace("T", " ");
  return `# Current time\n\nNow: ${date} ${weekday} ${time} ${TIME_ZONE} (${offset === "UTC" ? "UTC+0" : offset}). Current UTC: ${utcTime}.`;
}

export function formatMailItem(m: MailMessage): string {
  return [
    `## Message #${m.id} from ${m.from.name} (${m.from.id}), ${formatLocalStamp(m.sentAt)}`,
    `To: ${m.to.map((t) => `${t.name} (${t.id})`).join(", ")}`,
    `Subject: ${m.subject}`,
    "",
    m.body,
  ].join("\n");
}

export function formatNewMail(mail: MailMessage[]): string {
  return `# New messages from other experts

The mailbox delivered ${mail.length === 1 ? "this message" : `these ${mail.length} messages`} to you with the user's message. They come from other experts, not from the user: take them into account, tell the user briefly what arrived and what it means for them, and suggest a next step. Act on them only as far as the user asks or approves.

${mail.map(formatMailItem).join("\n\n")}`;
}

export function formatTurn(m: ChatMessage): string {
  const role = m.role === "user" ? "User" : "Assistant";
  const stamp = m.timestamp ? `[${formatLocalStamp(m.timestamp)}] ` : "";
  let s = `${stamp}${role}: ${m.content}`;
  if (m.role === "assistant" && m.mail && m.mail.length > 0) {
    s = `[Mailbox: messages from other experts delivered before this reply]\n${m.mail.map(formatMailItem).join("\n\n")}\n\n${s}`;
  }
  if (m.attachments && m.attachments.length > 0) {
    const refs = m.attachments
      .map((a) => `[attached ${a.type}: ${a.path}]`)
      .join(" ");
    s += `\n${refs}`;
  }
  return s;
}

export function formatLocalStamp(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const { date, time } = localParts(d);
  return `${date} ${time}`;
}

export function formatMemorySection(memoryDir: string, inventory: MemoryFile[]): string {
  const today = localParts(new Date()).date;
  const monthFile = today.slice(0, 7) + ".md";

  const groups: Record<string, MemoryFile[]> = { readonly: [], editable: [], journal: [], archived: [] };
  for (const f of inventory) groups[f.category].push(f);

  const lines: string[] = [];
  lines.push(`Memory location: ${memoryDir}`);
  lines.push(`You have access to memory files via Read, Edit, and Write tools (only in this directory). Read freely. **Write rarely.**`);
  lines.push("");
  lines.push("## Reading discipline (CRITICAL)");
  lines.push("**Before answering ANY question that could be informed by memory, you MUST identify the relevant files from the inventory below and Read them in full.** The previews under \"Available files\" are for ROUTING only — they list section headings (or a short excerpt) so you can decide *which* files to open. They are NOT the content. Never answer from previews.");
  lines.push("");
  lines.push("Procedure for every user turn:");
  lines.push("1. Look at the question. Could memory have facts, numbers, decisions, history, or context relevant to the answer?");
  lines.push("2. **Check the \"Pinned files\" section first** — those are inlined in this prompt; their content is right here, no Read needed.");
  lines.push("3. If pinned content is not enough, scan the inventory and Read every non-pinned file that plausibly contains relevant content. Prefer reading too much over too little — Read calls are cheap and prompt-cached.");
  lines.push("4. If multiple files are plausibly relevant, Read them in **parallel** (one assistant turn, multiple Read tool calls).");
  lines.push("5. Only after reading, compose your answer.");
  lines.push("");
  lines.push("Skip Read **only** when:");
  lines.push("- The question is purely conversational (\"ahoj\", \"ďakujem\") with no factual content.");
  lines.push("- You have already Read the relevant file earlier in *this same chat* and the user has not changed the topic.");
  lines.push("- The question is unambiguously outside the scope of any file in the inventory.");
  lines.push("");
  lines.push("Failure mode to avoid: answering from imagination or stale recollection when the authoritative file is right there. When in doubt, Read.");
  lines.push("");
  lines.push("## File rules");
  lines.push("- `readonly/*` — reference only. **NEVER** modify these files. Treat them as immutable input.");
  lines.push("- `editable/*` — current-state files. May be rewritten **only when the user has confirmed a state change**.");
  lines.push("- `journal/*` — append-only chronological log. Current month file is `journal/" + monthFile + "`. Append a short entry **only after a confirmed decision or completed action**. NEVER modify older journal files.");
  lines.push("- `archived/*` — completed/closed documents moved here from `editable/`. Reference only. **NEVER** modify these files. Treat them as historical record.");
  lines.push("");
  lines.push("## Writing threshold (CRITICAL)");
  lines.push("**Default action is to NOT write.** Reading is fine; writing requires a high bar.");
  lines.push("");
  lines.push("Write to memory **only** when ONE of these is true:");
  lines.push("1. **User explicitly asks you to** — e.g. \"save this\", \"ulož to\", \"zapíš si\", \"aktualizuj X\", \"pridaj do todos\".");
  lines.push("2. **User reports a fait accompli** that materially changes recorded state — e.g. \"kúpil som\", \"objednal som\", \"predal som\", \"namontoval som\", \"zaplatil som\", \"dorazilo mi\", \"rozhodol som sa\". Past-tense, declarative.");
  lines.push("3. **User explicitly accepts your proposal** — e.g. you suggested X, user said \"ok\" / \"súhlas\" / \"poďme do toho\" / \"sprav to\".");
  lines.push("");
  lines.push("**Do NOT write** when:");
  lines.push("- User is exploring (\"čo si myslíš o\", \"mal by som\", \"uvažujem nad\", \"oplatí sa…\")");
  lines.push("- User asks a question — even one with a definite answer");
  lines.push("- You give advice the user has not accepted yet");
  lines.push("- The topic is hypothetical, future, or speculative");
  lines.push("- You are summarising what you both discussed without a concrete outcome");
  lines.push("");
  lines.push("**When in doubt: do nothing, or ASK first.** Format: \"Mám to zapísať do `editable/X.md`?\" and wait for confirmation.");
  lines.push("");
  lines.push("Bias toward writing nothing. The user dislikes unsolicited memory edits.");
  lines.push("");
  lines.push("## Research and sources");
  lines.push("When you use WebSearch or WebFetch to research something and write the results to memory, **always include the source URL** next to each finding. The user needs to be able to trace back where information came from.");
  lines.push("");

  const pinned = inventory.filter((f) => f.pinned && f.body);
  if (pinned.length > 0) {
    lines.push("## Pinned files (always loaded — DO NOT Read these)");
    lines.push("");
    lines.push("These files are foundational to your role and are loaded inline below every turn. Use them directly. The full content is here — calling Read on them is wasted (they are also marked `[pinned]` in the inventory below).");
    lines.push("");
    for (const f of pinned) {
      lines.push(`### \`${f.relativePath}\``);
      lines.push("");
      lines.push(f.body!);
      lines.push("");
    }
  }

  lines.push("## Available files");
  for (const cat of ["readonly", "editable", "journal", "archived"] as const) {
    const files = groups[cat];
    if (files.length === 0) continue;
    lines.push(`### ${cat}/`);
    for (const f of files) {
      const sizeKb = (f.size / 1024).toFixed(1);
      const tag = f.pinned ? " **[pinned, content above]**" : "";
      lines.push(`- \`${f.relativePath}\` (${sizeKb} KB)${tag}`);
      if (f.preview) lines.push(`  ${f.preview}`);
    }
  }
  return lines.join("\n");
}
