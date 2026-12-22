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
import { SHARED_RULES_PATH } from "@/lib/dataDir";
import { claimProposals, decisionsToReport, formatDecisions, markReported } from "@/lib/proposals";
import { PROPOSAL_ID } from "@/mcp/proposals/store";
import { markRead, unreadFor } from "@/lib/mailbox";
import { addTaskChange } from "@/lib/tasks";
import type { TaskChange } from "@/lib/types";
import {
  CALENDAR_SECTION,
  QUESTIONS_SECTION,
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
import crypto from "node:crypto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const mailInFlight = new Map<string, Set<number>>();

// A tool result that is a proposal: {"proposal": "<id>", ...}, from whichever tool.
function proposalIdIn(content: string): string | null {
  try {
    const value = JSON.parse(content);
    return typeof value?.proposal === "string" && PROPOSAL_ID.test(value.proposal) ? value.proposal : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as ChatRequest & { effort?: string; chatId?: string };
  const { expertId, messages } = body;
  if (!isValidExpertId(expertId)) return new Response("invalid expertId", { status: 400 });
  if (!Array.isArray(messages) || messages.length === 0) return new Response("messages required", { status: 400 });
  if (body.chatId !== undefined && body.chatId !== null && !isValidChatId(body.chatId)) {
    return new Response("invalid chatId", { status: 400 });
  }
  // Attachments are only ever this chat's own uploads. Any other path would open the model's
  // file tools to that folder.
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

  systemPrompt += `\n\n${QUESTIONS_SECTION}`;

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
  // The user's decisions on this chat's proposals since the expert last heard; marked as
  // told after a clean reply, so a failed turn tells it again.
  const decided = chatId ? decisionsToReport(chatId) : [];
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
    if (decided.length > 0) contextSections.push(formatDecisions(decided));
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

  const runClaude = (resume: string | null) =>
    streamClaudeChat({
      prompt: buildPrompt(!resume),
      systemPrompt,
      model: expert.model,
      tools,
      editDirs: hasMemory ? [expert.memoryDir!] : [],
      readDirs: Array.from(attachmentDirs),
      effort,
      signal: req.signal,
      resume: resume ?? undefined,
      persistSession: chatId != null,
      mcpConfig: mcp.config,
    }).events;

  const encoder = new TextEncoder();
  // Snapshot memory before the expert runs; after each Edit/Write the diff against
  // this is streamed as a "changes" event and saved with the reply.
  const memoryDir = hasMemory ? expert.memoryDir! : null;
  const memoryBefore = memoryDir ? await snapshotMemory(memoryDir) : null;

  // Unread mailbox messages go with this user message; they're marked read only after
  // a clean reply, so a failed or stopped turn delivers them again. A message another turn of
  // this expert is delivering right now (another chat or device) isn't delivered twice; taken
  // right before the stream, whose finally releases it.
  const delivering = mailInFlight.get(expert.id) ?? new Set<number>();
  const mail = (await unreadFor(expert.id)).filter((m) => !delivering.has(m.id));
  for (const m of mail) delivering.add(m.id);
  mailInFlight.set(expert.id, delivering);
  const releaseMail = () => {
    for (const m of mail) delivering.delete(m.id);
  };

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
      const mcpToolIds = new Set<string>();
      let proposalIds: string[] = [];
      const reportChanges = async () => {
        if (!memoryDir || !memoryBefore) return;
        const changes = diffSnapshots(memoryBefore, await snapshotMemory(memoryDir));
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
            if (evt.type === "tool_use" && (evt.name === "Edit" || evt.name === "Write")) {
              writeToolIds.add(evt.id);
            }
            if (evt.type === "tool_use" && (evt.name === "mcp__tasks__add_task" || evt.name === "mcp__tasks__update_task")) {
              taskToolIds.add(evt.id);
            }
            if (evt.type === "tool_use" && evt.name.startsWith("mcp__")) mcpToolIds.add(evt.id);
            send(evt);
            if (evt.type === "tool_result" && !evt.isError && writeToolIds.has(evt.toolUseId)) {
              await reportChanges();
            }
            if (evt.type === "tool_result" && !evt.isError && mcpToolIds.has(evt.toolUseId)) {
              const id = proposalIdIn(evt.content);
              if (id && !proposalIds.includes(id) && claimProposals([id], expert.id, chatId).length) {
                proposalIds = [...proposalIds, id];
                send({ type: "proposals", ids: proposalIds });
              }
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
        if (decided.length > 0 && finished?.ok && !req.signal.aborted) markReported(decided.map((p) => p.id));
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
        releaseMail();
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
