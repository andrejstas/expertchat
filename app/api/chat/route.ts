import { streamClaudeChat } from "@/lib/claude-cli";
import { listExperts, loadExpert, loadMemoryInventory } from "@/lib/experts";
import {
  EFFORT_VALUES,
  type Effort,
  loadChatSession,
  saveChatSession,
  clearChatSession,
  fingerprintMessages,
  isValidChatId,
} from "@/lib/chats";
import { attachmentsDirFor } from "@/lib/attachments";
import { isValidExpertId } from "@/lib/expertId";
import type { ChatRequest } from "@/lib/types";
import { NextRequest } from "next/server";
import { snapshotMemory, diffSnapshots } from "@/lib/memoryDiff";
import { mcpForExpert } from "@/lib/mcp";
import { EXPERTS_DIR, SHARED_RULES_PATH } from "@/lib/dataDir";
import { markRead, unreadFor } from "@/lib/mailbox";
import { addTaskChange } from "@/lib/tasks";
import type { TaskChange } from "@/lib/types";
import {
  CALENDAR_SECTION,
  DIAGRAMS_SECTION,
  formatCurrentTimeSection,
  formatMemorySection,
  formatNewMail,
  formatOtherExpertsSection,
  formatSharedRulesSection,
  formatTurn,
  readSharedRules,
} from "@/lib/sharedPrompt";
import path from "node:path";
import fs from "node:fs/promises";
import crypto from "node:crypto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const body = (await req.json()) as ChatRequest & { effort?: string; chatId?: string };
  const { expertId, messages } = body;
  if (!isValidExpertId(expertId)) return new Response("invalid expertId", { status: 400 });
  if (!Array.isArray(messages) || messages.length === 0) return new Response("messages required", { status: 400 });
  if (body.chatId !== undefined && body.chatId !== null && !isValidChatId(body.chatId)) {
    return new Response("invalid chatId", { status: 400 });
  }
  // Attachments are only ever this chat's own uploads. Any other path would open the model's
  // file tools (--add-dir) to that folder.
  const ownAttachmentsDir = body.chatId ? attachmentsDirFor(expertId, body.chatId) : null;
  for (const m of messages) {
    for (const a of m.attachments ?? []) {
      if (!ownAttachmentsDir || typeof a.path !== "string" || path.dirname(path.resolve(a.path)) !== ownAttachmentsDir) {
        return new Response("attachment outside this chat", { status: 400 });
      }
    }
  }
  const effort: Effort | undefined =
    body.effort && EFFORT_VALUES.includes(body.effort as Effort)
      ? (body.effort as Effort)
      : undefined;

  const [expert, allExperts] = await Promise.all([
    loadExpert(expertId),
    listExperts(),
  ]);
  const inventory = await loadMemoryInventory(expert.memoryDir);
  let mcp;
  try {
    mcp = await mcpForExpert(expert.id, expert.toolServers);
  } catch (e) {
    return new Response((e as Error).message, { status: 500 });
  }
  if (mcp.missing.length > 0) {
    console.warn(`[mcp] expert "${expert.id}": not in data/mcp.json, skipped: ${mcp.missing.join(", ")}`);
  }
  const otherExperts = allExperts.filter((e) => e.id !== expertId);

  const latest = messages[messages.length - 1];
  if (!latest || latest.role !== "user") {
    return new Response("Last message must be from user", { status: 400 });
  }
  const priorTurns = messages.slice(0, -1);
  // Unread mailbox messages go with this user message; they're marked read only after
  // a clean reply, so a failed or stopped turn delivers them again.
  const mail = await unreadFor(expert.id);

  // The system prompt must stay byte-identical across turns so it is served from
  // prompt cache. Anything that changes per turn (current time, transcript) goes
  // into the user prompt below instead.
  let systemPrompt = expert.systemPrompt;

  const sharedRules = readSharedRules(SHARED_RULES_PATH);
  if (sharedRules) systemPrompt += `\n\n${formatSharedRulesSection(sharedRules)}`;
  // A resumed CLI session keeps the system prompt it started with and ignores a new
  // --system-prompt-file, so an edit to these must start a new session.
  const promptKey = crypto.createHash("sha256").update(JSON.stringify([expert.systemPrompt, sharedRules])).digest("hex");

  // Diagrams (Mermaid) — universal for all experts. The UI renders ` ```mermaid `
  // code blocks as actual diagrams, so use them whenever a visual would be clearer
  // than prose: project timelines (gantt), decision trees / flowcharts, sequences,
  // simple architecture, dependencies, mind maps.
  systemPrompt += `\n\n${DIAGRAMS_SECTION}`;

  // Calendar events — universal for all experts. The UI renders an ICS code block
  // as a one-click "Add to Calendar" button (no scheduler, no extra services).
  systemPrompt += `\n\n${CALENDAR_SECTION}`;

  if (otherExperts.length > 0) {
    systemPrompt += `\n\n${formatOtherExpertsSection(otherExperts)}`;
  }

  if (expert.memoryDir && inventory.length > 0) {
    systemPrompt += `\n\n# Memory\n\n${formatMemorySection(expert.memoryDir, inventory)}`;
  }

  // Current time — without this, Claude has no idea what date or time it is
  // (--system-prompt-file overrides the CLI's default dynamic sections).
  // Collect attachment dirs from any message that references attachments —
  // need --add-dir scope for the model's Read tool to access these files.
  const attachmentDirs = new Set<string>();
  for (const m of messages) {
    for (const a of m.attachments ?? []) {
      attachmentDirs.add(path.dirname(a.path));
    }
  }

  // Compose the latest user message with attachment hints for the model.
  let messageText = latest.content;
  if (latest.attachments && latest.attachments.length > 0) {
    const lines = latest.attachments.map((a) => {
      const verb = a.type === "image" ? "image" : a.type === "pdf" ? "PDF" : "text file";
      return `- ${verb}: \`${a.path}\` (${a.name}, ${(a.size / 1024).toFixed(1)} KB)`;
    });
    messageText += `\n\n[The user attached the following file(s). Use the Read tool with the exact paths above to view them.]\n${lines.join("\n")}`;
  }

  // When the chat's CLI session already holds exactly these prior turns, resume it:
  // the history is then served from prompt cache instead of being re-sent (and
  // re-processed) as one huge uncached transcript every turn. The session is
  // consumed here and only re-saved after a clean finish, so an aborted or failed
  // turn falls back to the full transcript next time.
  const chatId = typeof body.chatId === "string" ? body.chatId : null;
  const session = chatId ? await loadChatSession(expertId, chatId) : null;
  const resumable =
    session &&
    session.messageCount === priorTurns.length &&
    session.fingerprint === fingerprintMessages(priorTurns) &&
    (session.tools ?? "") === mcp.key &&
    session.prompt === promptKey
      ? session.sessionId
      : null;
  if (chatId && session) await clearChatSession(expertId, chatId);

  // Current time — without this, Claude has no idea what date or time it is
  // (--system-prompt-file overrides the CLI's default dynamic sections).
  const buildPrompt = (withTranscript: boolean) => {
    const contextSections = [formatCurrentTimeSection()];
    if (withTranscript && priorTurns.length > 0) {
      const transcript = priorTurns
        .map((m) => formatTurn(m))
        .join("\n\n");
      contextSections.push(`# Prior conversation in this chat\n\n${transcript}`);
    }
    if (mail.length > 0) contextSections.push(formatNewMail(mail));
    return `${contextSections.join("\n\n")}\n\n# Current user message\n\n${messageText}`;
  };

  const hasMemory = expert.memoryDir && inventory.length > 0;
  const hasAttachments = attachmentDirs.size > 0;
  // Web tools are always on. Read/Edit/Write enabled when memory exists OR when
  // the user attached files (so the model can Read them).
  const tools = [
    ...(hasMemory || hasAttachments ? ["Read", "Edit", "Write"] : []),
    "WebFetch",
    "WebSearch",
  ];
  const addDirs = [
    ...(hasMemory ? [expert.memoryDir!] : []),
    ...Array.from(attachmentDirs),
  ];

  const runClaude = (resume: string | null) =>
    streamClaudeChat({
      prompt: buildPrompt(!resume),
      systemPrompt,
      model: expert.model,
      tools,
      addDirs,
      effort,
      signal: req.signal,
      resume: resume ?? undefined,
      persistSession: chatId != null,
      mcpConfig: mcp.config,
    }).events;

  const encoder = new TextEncoder();
  // Snapshot memory before the expert runs; after each Edit/Write the diff against
  // this is streamed as a "changes" event and saved with the reply. An expert with the
  // built-in "experts" tool can edit other experts' files and editable/ memory, so those
  // are diffed too.
  const memoryDir = hasMemory ? expert.memoryDir! : null;
  const memoryBefore = memoryDir ? await snapshotMemory(memoryDir) : null;
  const expertsDir = expert.toolServers.includes("experts") ? EXPERTS_DIR : null;
  const expertsBefore = expertsDir ? await snapshotMemory(expertsDir) : null;
  const snapshotShared = async () => {
    const text = await fs.readFile(SHARED_RULES_PATH, "utf-8").catch(() => undefined);
    return new Map(text === undefined ? [] : [["shared.md", text]]);
  };
  const sharedBefore = expertsDir ? await snapshotShared() : null;
  const otherMemory = expertsDir
    ? (await listExperts().catch(() => [])).filter((e) => e.id !== expert.id && e.memoryDir)
    : [];
  const snapshotOtherMemory = async () => {
    const snap = new Map<string, string>();
    for (const e of otherMemory) {
      for (const [rel, text] of await snapshotMemory(path.join(e.memoryDir!, "editable"))) {
        snap.set(`memory/${e.id}/editable/${rel}`, text);
      }
    }
    return snap;
  };
  const otherMemoryBefore = expertsDir ? await snapshotOtherMemory() : null;

  const readable = new ReadableStream({
    async start(controller) {
      const send = (obj: any) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
        } catch {}
      };

      send({ type: "stage", kind: "spawning" });

      const hbInterval = setInterval(() => send({ type: "heartbeat" }), 2000);

      let firstInnerEvent = true;
      const writeToolIds = new Set<string>();
      let lastChangesKey = "[]";
      const taskToolIds = new Set<string>();
      let taskChanges: TaskChange[] = [];
      const reportChanges = async () => {
        if (!memoryDir && !expertsDir) return;
        const changes = [
          ...(memoryDir && memoryBefore ? diffSnapshots(memoryBefore, await snapshotMemory(memoryDir)) : []),
          ...(expertsDir && expertsBefore
            ? diffSnapshots(expertsBefore, await snapshotMemory(expertsDir)).map((c) => ({ ...c, path: `experts/${c.path}` }))
            : []),
          ...(sharedBefore ? diffSnapshots(sharedBefore, await snapshotShared()) : []),
          ...(otherMemoryBefore ? diffSnapshots(otherMemoryBefore, await snapshotOtherMemory()) : []),
        ];
        const key = JSON.stringify(changes);
        if (key === lastChangesKey) return;
        lastChangesKey = key;
        send({ type: "changes", changes });
      };
      try {
        let resume = resumable;
        let replyText = "";
        let finished: { sessionId: string | null; ok: boolean } | null = null;
        while (true) {
          let produced = false;
          let sessionMissing = false;
          for await (const evt of runClaude(resume)) {
            if (evt.type === "result") {
              if (evt.isError && resume && !produced && evt.numTurns === 0) {
                sessionMissing = true;
                continue;
              }
              if (evt.isError) send({ type: "error", message: evt.message });
              finished = { sessionId: evt.sessionId, ok: !evt.isError };
              continue;
            }
            if (firstInnerEvent) {
              send({ type: "stage", kind: "connected" });
              firstInnerEvent = false;
            }
            produced = true;
            if (evt.type === "text") replyText += evt.delta;
            if (evt.type === "tool_use" && (evt.name === "Edit" || evt.name === "Write" || evt.name.startsWith("mcp__experts__edit_") || evt.name === "mcp__experts__add_memory_file")) {
              writeToolIds.add(evt.id);
            }
            if (evt.type === "tool_use" && (evt.name === "mcp__tasks__add_task" || evt.name === "mcp__tasks__update_task")) {
              taskToolIds.add(evt.id);
            }
            send(evt);
            if (evt.type === "tool_result" && !evt.isError && writeToolIds.has(evt.toolUseId)) {
              await reportChanges();
            }
            if (evt.type === "tool_result" && !evt.isError && taskToolIds.has(evt.toolUseId)) {
              const next = addTaskChange(taskChanges, evt.content);
              if (next !== taskChanges) {
                taskChanges = next;
                send({ type: "tasks", changes: taskChanges });
              }
            }
          }
          if (!sessionMissing) break;
          resume = null;
        }
        await reportChanges();
        if (mail.length > 0 && finished?.ok && !req.signal.aborted) {
          markRead(expert.id, mail.map((m) => m.id));
          send({ type: "mail", messages: mail });
        }
        if (chatId && finished?.ok && finished.sessionId && !req.signal.aborted) {
          await saveChatSession(expertId, chatId, {
            sessionId: finished.sessionId,
            messageCount: priorTurns.length + 2,
            fingerprint: fingerprintMessages([
              ...priorTurns,
              { role: "user", content: latest.content },
              { role: "assistant", content: replyText },
            ]),
            tools: mcp.key,
            prompt: promptKey,
          });
        }
      } catch (err) {
        send({ type: "error", message: (err as Error).message });
      } finally {
        clearInterval(hbInterval);
        try { controller.close(); } catch {}
      }
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Expert-Id": expert.id,
    },
  });
}
