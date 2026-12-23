"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import ExpertSidebar, { MenuButton } from "./ExpertSidebar";
import Message, { ToolEvent } from "./Message";
import type { Activity } from "./MessageActivity";
import type { LiveState, Stage } from "./LiveStatus";
import MemoryPanel from "./MemoryPanel";
import RemoteButton from "./RemoteButton";
import SearchPalette from "./SearchPalette";
import { expertColor, expertColorClasses, type ExpertColor } from "@/lib/expertColor";
import EditExpertDialog from "./EditExpertDialog";
import HomeView from "./HomeView";
import { useSwipeToClose } from "./useSwipeToClose";
import { ExpertColorsProvider } from "./ExpertColors";
import { ExpertAvatar } from "./ExpertAvatar";
import ModelPill from "./ModelPill";
import NewExpertDialog from "./NewExpertDialog";
import type { FileChange, MailMessage, TaskChange } from "@/lib/types";
import MailView from "./MailView";
import { MailIcon } from "./MailCard";
import {
  ReplyChip,
  ReplyEditor,
  findTextRange,
  formatReplies,
  loadReplies,
  normalizeQuote,
  paintHighlight,
  replyRoot,
  saveReplies,
  type EditorState,
  type Reply,
} from "./Replies";
import ArchiveView, { ArchiveIcon } from "./ArchiveView";
import TasksView, { localDate } from "./TasksView";

interface Expert {
  id: string;
  name: string;
  description: string;
  model: string;
  modelOverride: boolean;
  color?: string | null;
}

export interface AttachmentRef {
  type: "image" | "pdf" | "text";
  path: string;
  relPath: string;
  name: string;
  size: number;
  mime: string;
}

interface Msg {
  role: "user" | "assistant";
  content: string;
  expertId?: string;
  toolEvents?: ToolEvent[];
  activity?: Activity;
  attachments?: AttachmentRef[];
  timestamp?: string;
  live?: LiveState;
  changes?: FileChange[];
  mail?: MailMessage[];
  tasks?: TaskChange[];
  proposals?: string[];
}

function makeInitialLive(): LiveState {
  const now = Date.now();
  return {
    startedAt: now,
    lastEventAt: now,
    stages: [{ kind: "spawning", label: "⚙️ starting Claude", startedAt: now }],
  };
}

function closeOpenStages(stages: Stage[], at: number): void {
  for (const s of stages) if (s.endedAt == null) s.endedAt = at;
}

function compactNum(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10000) return `${(n / 1000).toFixed(1)}k`;
  return `${Math.round(n / 1000)}k`;
}

function basename(p: string): string {
  const cleaned = p.replace(/[/\\]+$/, "");
  const parts = cleaned.split(/[/\\]/);
  return parts[parts.length - 1] || p;
}

function summariseToolInput(name: string, input: any): { label: string; detail?: string } {
  const ICON: Record<string, string> = {
    Read: "📖", Edit: "✏️", Write: "📝",
    WebFetch: "🌐", WebSearch: "🔍",
  };
  const icon = ICON[name] ?? "🔧";
  if (!input || typeof input !== "object") return { label: `${icon} ${name}` };

  if (name === "Read" || name === "Edit" || name === "Write") {
    const fp = typeof input.file_path === "string" ? input.file_path : "";
    return { label: `${icon} ${name} ${fp ? basename(fp) : ""}`.trim() };
  }
  if (name === "WebFetch") {
    const url = typeof input.url === "string" ? input.url : "";
    let host = url;
    try { host = new URL(url).hostname; } catch {}
    return { label: `${icon} WebFetch ${host}`.trim() };
  }
  if (name === "WebSearch") {
    const q = typeof input.query === "string" ? input.query : "";
    const short = q.length > 40 ? q.slice(0, 37) + "…" : q;
    return { label: `${icon} Search "${short}"` };
  }
  return { label: `${icon} ${name}` };
}

function applyEventToLive(live: LiveState, evt: any): LiveState {
  const now = Date.now();
  const stages = live.stages.map((s) => ({ ...s }));

  if (evt.type === "heartbeat") {
    return { ...live, lastEventAt: now };
  }

  if (evt.type === "stage" && evt.kind === "spawning") {
    return { ...live, lastEventAt: now };
  }

  if (evt.type === "stage" && evt.kind === "connected") {
    closeOpenStages(stages, now);
    stages.push({ kind: "connected", label: "🔗 awaiting first token", startedAt: now });
    return { ...live, lastEventAt: now, stages };
  }

  if (evt.type === "thinking_delta") {
    const last = stages[stages.length - 1];
    if (last && last.kind === "thinking" && last.endedAt == null) {
      const chars = (last as any)._chars + (evt.delta?.length ?? 0);
      (last as any)._chars = chars;
      last.detail = `${compactNum(chars)} chars`;
    } else {
      closeOpenStages(stages, now);
      const newStage: Stage & { _chars?: number } = {
        kind: "thinking",
        label: "💭 thinking",
        startedAt: now,
        detail: `${compactNum(evt.delta?.length ?? 0)} chars`,
      };
      newStage._chars = evt.delta?.length ?? 0;
      stages.push(newStage);
    }
    return { ...live, lastEventAt: now, stages };
  }

  if (evt.type === "tool_use") {
    closeOpenStages(stages, now);
    const { label } = summariseToolInput(evt.name, evt.input);
    stages.push({
      kind: "tool",
      label,
      startedAt: now,
    });
    (stages[stages.length - 1] as any)._toolId = evt.id;
    return { ...live, lastEventAt: now, stages };
  }

  if (evt.type === "tool_result") {
    for (let i = stages.length - 1; i >= 0; i--) {
      const s: any = stages[i];
      if (s.kind === "tool" && s._toolId === evt.toolUseId && s.endedAt == null) {
        s.endedAt = now;
        const len = typeof evt.content === "string" ? evt.content.length : 0;
        s.detail = evt.isError ? "error" : `${compactNum(len)} chars`;
        break;
      }
    }
    return { ...live, lastEventAt: now, stages };
  }

  if (evt.type === "text") {
    const last = stages[stages.length - 1];
    if (last && last.kind === "text" && last.endedAt == null) {
      const chars = (last as any)._chars + (evt.delta?.length ?? 0);
      (last as any)._chars = chars;
      last.detail = `~${compactNum(Math.round(chars / 4))} tok`;
    } else {
      closeOpenStages(stages, now);
      const chars = evt.delta?.length ?? 0;
      const newStage: Stage & { _chars?: number } = {
        kind: "text",
        label: "✍️ writing response",
        startedAt: now,
        detail: `~${compactNum(Math.round(chars / 4))} tok`,
      };
      newStage._chars = chars;
      stages.push(newStage);
    }
    return { ...live, lastEventAt: now, stages };
  }

  if (evt.type === "error") {
    closeOpenStages(stages, now);
    stages.push({
      kind: "error",
      label: `❌ error: ${String(evt.message ?? "unknown").slice(0, 80)}`,
      startedAt: now,
    });
    return { ...live, lastEventAt: now, stages };
  }

  return { ...live, lastEventAt: now };
}

const ALLOWED_MIMES = new Set([
  "image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif",
  "image/heic", "image/heif",
  "application/pdf", "text/plain", "text/markdown",
  "text/x-markdown", "application/markdown", "application/x-markdown",
]);
const ALLOWED_EXTS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "pdf", "txt", "md", "markdown",
]);
const MAX_BYTES = 5 * 1024 * 1024;

function isAllowedFile(f: File): boolean {
  if (ALLOWED_MIMES.has(f.type)) return true;
  const ext = f.name.toLowerCase().split(".").pop() ?? "";
  return ALLOWED_EXTS.has(ext);
}

interface PendingFile {
  id: string;
  file: File;
  previewUrl: string | null;
}

// Sent for the user to have an expert read its unread mail: an ordinary user message, so the
// chat route delivers the mail with it as with any other.
const MAILBOX_MESSAGE = "Check your mailbox";

const NO_REPLIES: Reply[] = [];

interface QueuedMsg {
  id: string;
  text: string;
  files: PendingFile[];
}

const MAX_QUEUE = 3;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORT_LEVELS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface ChatMeta {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  msgCount: number;
  effort: Effort;
  archivedAt?: string;
}

const STORAGE_LAST_EXPERT = "expert-chat:lastExpert";
const STORAGE_LAST_CHAT_PREFIX = "expert-chat:lastChat:";

function EffortPill({
  effort,
  onChange,
  disabled,
}: {
  effort: Effort;
  onChange: (e: Effort) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const dotColor =
    effort === "low" ? "bg-emerald-400"
    : effort === "medium" ? "bg-sky-400"
    : effort === "high" ? "bg-amber-400"
    : effort === "xhigh" ? "bg-orange-400"
    : "bg-rose-400";
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        className="flex items-center gap-1.5 text-[10.5px] text-ink-300 px-2 py-1 rounded-md bg-ink-900 border border-blend hover:border-ink-700 disabled:opacity-50 transition"
        title="Effort level"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
        <span className="font-mono whitespace-nowrap"><span className="hidden md:inline">effort: </span>{effort}</span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full mt-1 z-20 bg-ink-900 border border-ink-800 rounded-lg shadow-elev-3 py-1 min-w-[110px]">
            {EFFORT_LEVELS.map((lvl) => (
              <button
                key={lvl}
                onClick={() => { onChange(lvl); setOpen(false); }}
                className={`w-full text-left px-3 py-1.5 text-[12px] flex items-center gap-2 transition ${
                  lvl === effort ? "bg-accent-500/10 text-ink-100" : "hover:bg-ink-850 text-ink-300"
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${
                  lvl === "low" ? "bg-emerald-400"
                  : lvl === "medium" ? "bg-sky-400"
                  : lvl === "high" ? "bg-amber-400"
                  : lvl === "xhigh" ? "bg-orange-400"
                  : "bg-rose-400"
                }`} />
                <span className="font-mono">{lvl}</span>
                {lvl === effort && <span className="ml-auto text-accent-300">✓</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const MAIL_SEEN_KEY = "expert-chat:mail-seen-at";

function rememberExpert(id: string) {
  try { window.localStorage.setItem(STORAGE_LAST_EXPERT, id); } catch {}
}
function rememberChat(expertId: string, chatId: string) {
  try { window.localStorage.setItem(STORAGE_LAST_CHAT_PREFIX + expertId, chatId); } catch {}
}
function recallExpert(): string | null {
  try { return window.localStorage.getItem(STORAGE_LAST_EXPERT); } catch { return null; }
}
function recallChat(expertId: string): string | null {
  try { return window.localStorage.getItem(STORAGE_LAST_CHAT_PREFIX + expertId); } catch { return null; }
}

// Streams emit one event per token; rendering each one re-parses the whole
// reply's markdown, which is quadratic in reply length. Coalesce to one render per frame.
function createFrameBatcher() {
  let frame: number | null = null;
  let pending: (() => void) | null = null;
  return {
    schedule(update: () => void) {
      pending = update;
      if (frame == null) {
        frame = requestAnimationFrame(() => {
          frame = null;
          const run = pending;
          pending = null;
          run?.();
        });
      }
    },
    flush() {
      if (frame != null) cancelAnimationFrame(frame);
      frame = null;
      const run = pending;
      pending = null;
      run?.();
    },
  };
}

function buildPath(expertId: string | null, chatId: string | null): string {
  if (!expertId) return "/";
  if (!chatId) return `/c/${expertId}`;
  return `/c/${expertId}/${chatId}`;
}

// /c/<expert>/archived is the expert's archive; chat ids never look like that.
const ARCHIVE_SEGMENT = "archived";

function parsePath(pathname: string): { expertId: string | null; chatId: string | null; archive: boolean; home: boolean } {
  if (/^\/home\/?$/.test(pathname)) return { expertId: null, chatId: null, archive: false, home: true };
  const m = pathname.match(/^\/c\/([^/]+)(?:\/([^/]+))?\/?$/);
  if (!m) return { expertId: null, chatId: null, archive: false, home: false };
  if (m[2] === ARCHIVE_SEGMENT) return { expertId: m[1], chatId: null, archive: true, home: false };
  return { expertId: m[1], chatId: m[2] ?? null, archive: false, home: false };
}

function estimateTokens(messages: Msg[]): number {
  const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  return Math.round(totalChars / 3.5);
}

export default function ChatPanel() {
  const router = useRouter();
  const pathname = usePathname();
  const [{ expertId: initialExpertId, chatId: initialChatId }] = useState(() => parsePath(pathname));

  const [experts, setExperts] = useState<Expert[]>([]);
  const [expertsLoading, setExpertsLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(initialExpertId);
  // Soft chime when an expert finishes a reply; the switch in the sidebar turns it on or off.
  const [chimeOn, setChimeOn] = useState(true);
  const audioRef = useRef<AudioContext | null>(null);
  // Browsers only allow sound after a user gesture: create/resume the context when the user sends.
  function primeAudio() {
    try {
      if (!audioRef.current) audioRef.current = new AudioContext();
      if (audioRef.current.state === "suspended") void audioRef.current.resume();
    } catch {}
  }
  function playChime() {
    const ctx = audioRef.current;
    if (!ctx) return;
    // Two soft sine notes (E6, then A6) with a gentle fade.
    const now = ctx.currentTime;
    [
      { freq: 1318.5, at: 0 },
      { freq: 1760, at: 0.12 },
    ].forEach(({ freq, at }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, now + at);
      gain.gain.linearRampToValueAtTime(0.07, now + at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.6);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + at);
      osc.stop(now + at + 0.65);
    });
  }
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(true);
  // Phone width: the sidebar is a drawer, the memory panel covers the chat (so it starts closed).
  const [navOpen, setNavOpen] = useState(false);
  const drawerRef = useSwipeToClose<HTMLDivElement>(navOpen, () => setNavOpen(false));
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    if (window.matchMedia("(max-width: 767px)").matches) setMemoryOpen(false);
    setTouch(window.matchMedia("(hover: none)").matches);
  }, []);
  const [memoryRefreshKey, setMemoryRefreshKey] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [newExpertOpen, setNewExpertOpen] = useState(false);
  const [editExpertOpen, setEditExpertOpen] = useState(false);

  // Multi-chat state
  const [chats, setChats] = useState<ChatMeta[]>([]);
  const [currentChatId, setCurrentChatId] = useState<string | null>(initialChatId);
  const [currentEffort, setCurrentEffort] = useState<Effort>("high");
  const [chatsRefresh, setChatsRefresh] = useState(0);

  // ↑/↓ history navigation
  const [historyIndex, setHistoryIndex] = useState(-1);
  const draftRef = useRef("");

  // Edit-and-resend state
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");

  // Drag-drop attachments
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [queue, setQueue] = useState<QueuedMsg[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [toast, setToast] = useState<{ msg: string; kind: "error" | "success" } | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const archiveOpen = parsePath(pathname).archive;
  const homeOpen = parsePath(pathname).home;
  // Set once the archive was opened with the button: there is then an app page before it in
  // the history, so closing it goes back. Opened straight from a URL, closing opens a chat.
  const archiveFromAppRef = useRef(false);
  const [tasksTick, setTasksTick] = useState(0);
  const [tasksDue, setTasksDue] = useState(0);
  const [mailTick, setMailTick] = useState(0);
  const [mailSummary, setMailSummary] = useState<{ unread: Record<string, number>; newCount: number }>({ unread: {}, newCount: 0 });

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stickToBottomRef = useRef(true);
  const rafRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // A reply keeps streaming when the user opens another chat: it's still saved to its own chat,
  // but no longer updates the screen or holds `busy` (the pathname effect moves streamRef on).
  const streamRef = useRef<{ id: number; chatId: string | null }>({ id: 0, chatId: null });
  function startStream(chatId: string | null) {
    const id = streamRef.current.id + 1;
    streamRef.current = { id, chatId };
    const shown = () => streamRef.current.id === id;
    const setShown: typeof setMessages = (v) => { if (shown()) setMessages(v); };
    return { shown, setShown, setChat: (c: string) => { if (shown()) streamRef.current.chatId = c; } };
  }

  const messageCacheRef = useRef<Map<string, Msg[]>>(new Map());

  // Unread mail per expert (badges) and messages since the mailbox was last opened.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const since = localStorage.getItem(MAIL_SEEN_KEY);
      fetch(`/api/mail/summary${since ? `?since=${encodeURIComponent(since)}` : ""}`)
        .then((r) => r.json())
        .then((s) => { if (!cancelled) setMailSummary(s); })
        .catch(() => {});
    };
    load();
    const id = setInterval(load, 10_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [mailTick]);

  function setMailboxOpen(open: boolean) {
    localStorage.setItem(MAIL_SEEN_KEY, new Date().toISOString());
    setMailOpen(open);
    if (open) setTasksOpen(false);
    setMailTick((k) => k + 1);
  }

  // Open tasks due today or earlier (badge on the Tasks button).
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch(`/api/tasks/summary?today=${localDate(new Date())}`)
        .then((r) => r.json())
        .then((s: { due?: number }) => { if (!cancelled && typeof s.due === "number") setTasksDue(s.due); })
        .catch(() => {});
    };
    load();
    const id = setInterval(load, 10_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [tasksTick]);

  function setTaskListOpen(open: boolean) {
    if (open && mailOpen) setMailboxOpen(false);
    setTasksOpen(open);
    setTasksTick((k) => k + 1);
  }

  function closeSideViews() {
    if (mailOpen) setMailboxOpen(false);
    if (tasksOpen) setTaskListOpen(false);
  }

  function setArchiveListOpen(open: boolean) {
    if (!selectedId) return;
    if (!open) {
      if (archiveFromAppRef.current) {
        router.back();
      } else {
        const saved = recallChat(selectedId);
        const target = currentChatId
          ?? chats.find((c) => c.id === saved)?.id
          ?? chats.find((c) => !c.archivedAt)?.id
          ?? null;
        router.replace(buildPath(selectedId, target));
        if (!target) setChatsRefresh((k) => k + 1);
      }
      return;
    }
    if (mailOpen) setMailboxOpen(false);
    if (tasksOpen) setTaskListOpen(false);
    if (archiveOpen) return;
    archiveFromAppRef.current = true;
    router.push(`/c/${selectedId}/${ARCHIVE_SEGMENT}`);
  }

  function markArchived(chatId: string, archived: boolean) {
    setChats((cs) => cs.map((c) => (c.id !== chatId ? c : archived ? { ...c, archivedAt: new Date().toISOString() } : { ...c, archivedAt: undefined })));
  }

  async function archiveChatAction(chatId: string, archived: boolean) {
    if (!selectedId) return;
    markArchived(chatId, archived);
    const r = await fetch(
      `/api/chats/archive?expertId=${encodeURIComponent(selectedId)}&id=${encodeURIComponent(chatId)}`,
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived }) },
    ).catch(() => null);
    if (!r?.ok) showToast(archived ? "Archiving failed" : "Restoring failed");
    setChatsRefresh((k) => k + 1);
  }

  useEffect(() => {
    if (currentChatId) messageCacheRef.current.set(currentChatId, messages);
  }, [currentChatId, messages]);

  // Next.js adds the new page's icon link on client navigation but leaves the old
  // one in <head>, so the tab can keep the previous expert's favicon.
  const selectedExpert = experts.find((e) => e.id === selectedId);
  // Changes when the icon's colour or initials do, so the browser doesn't keep a cached icon.
  const iconVersion = selectedExpert ? encodeURIComponent(`${selectedExpert.color ?? ""}-${selectedExpert.name}`) : "";
  useEffect(() => {
    const href = selectedId && !homeOpen ? `/api/expert-icon/${selectedId}?v=${iconVersion}` : "/icon.svg";
    const sync = () => {
      document.querySelectorAll('link[rel="icon"]').forEach((l) => {
        if (l.getAttribute("href") !== href) l.setAttribute("href", href);
      });
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.head, { childList: true });
    return () => observer.disconnect();
  }, [selectedId, iconVersion, homeOpen]);

  // The page's metadata sets the title on navigation; this keeps it right after a rename.
  useEffect(() => {
    if (homeOpen) document.title = "Expert Chat";
    else if (selectedExpert) document.title = selectedExpert.name;
  }, [selectedExpert?.name, homeOpen]);

  useEffect(() => {
    fetch("/api/experts")
      .then((r) => r.json())
      .then((list: Expert[]) => {
        setExperts(list);
        if (list.length === 0) return;
        if (!selectedId) {
          if (parsePath(window.location.pathname).home) return;
          const saved = recallExpert();
          const target = saved && list.find((e) => e.id === saved) ? saved : list[0].id;
          router.replace(buildPath(target, null));
        } else if (!list.find((e) => e.id === selectedId)) {
          showToast(`Expert "${selectedId}" not found`);
          router.replace("/");
        } else {
          rememberExpert(selectedId);
        }
      })
      .catch(console.error)
      .finally(() => setExpertsLoading(false));
    fetch("/api/settings")
      .then((r) => r.json())
      .then((s: { chime?: boolean }) => {
        setChimeOn(s.chime !== false);
      })
      .catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // First-mount only: pathname-sync effect's "differs from state" check skips
  // load when state was hydrated from the URL on initial render.
  useEffect(() => {
    if (initialExpertId && initialChatId) {
      void loadChat(initialExpertId, initialChatId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const { expertId: urlExpert, chatId: urlChat, archive, home } = parsePath(pathname);
    // Home covers the open chat without leaving it, like the archive.
    if (home) return;
    if (archive) {
      // The archive covers the open chat without leaving it, so a streaming reply goes on.
      if (urlExpert && urlExpert !== selectedId) {
        setSelectedId(urlExpert);
        rememberExpert(urlExpert);
      }
      return;
    }
    if (busy && streamRef.current.chatId && streamRef.current.chatId !== urlChat) {
      streamRef.current = { id: streamRef.current.id + 1, chatId: null };
      setBusy(false);
    }
    if (!urlExpert) return;

    if (urlExpert !== selectedId) {
      setSelectedId(urlExpert);
      rememberExpert(urlExpert);
    }
    if (urlExpert !== selectedId || urlChat !== currentChatId) returnQueueToInput();
    if (urlChat !== currentChatId) {
      if (urlChat) {
        void loadChat(urlExpert, urlChat);
      } else {
        setCurrentChatId(null);
        setMessages([]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    fetch(`/api/chats/list?expertId=${encodeURIComponent(selectedId)}`)
      .then((r) => r.json())
      .then(async (data: { chats: ChatMeta[] }) => {
        if (cancelled) return;
        setChats(data.chats);
        const here = parsePath(pathname);
        if (here.archive || here.home) return;

        const { chatId: urlChat, expertId: urlExpert } = parsePath(pathname);
        if (urlChat && data.chats.find((c) => c.id === urlChat)) return;
        if (urlChat && urlExpert === selectedId) {
          showToast(`Chat "${urlChat}" not found`);
          router.replace(buildPath(selectedId, null));
          return;
        }
        const found = data.chats.find((c) => c.id === currentChatId);
        if (!found) {
          const saved = recallChat(selectedId);
          const target =
            saved && data.chats.find((c) => c.id === saved)
              ? saved
              : data.chats.find((c) => !c.archivedAt)?.id;
          if (target) {
            await loadChat(selectedId, target);
            router.replace(buildPath(selectedId, target));
          } else {
            const newId = await startNewChat(selectedId);
            router.replace(buildPath(selectedId, newId));
          }
        }
      })
      .catch(console.error);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, chatsRefresh]);

  async function loadChat(expertId: string, chatId: string) {
    const cached = messageCacheRef.current.get(chatId);
    if (cached) {
      setMessages(cached);
      setCurrentChatId(chatId);
      rememberChat(expertId, chatId);
      setHistoryIndex(-1);
      stickToBottomRef.current = true;
      requestAnimationFrame(() => {
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    }

    try {
      const r = await fetch(
        `/api/chats/get?expertId=${encodeURIComponent(expertId)}&id=${encodeURIComponent(chatId)}`,
      );
      if (!r.ok) return;
      const chat = await r.json();
      const loaded: Msg[] = (chat.messages ?? []).map((m: any) => ({
        role: m.role,
        content: m.content,
        expertId: m.role === "assistant" ? expertId : undefined,
        attachments: Array.isArray(m.attachments) ? m.attachments : undefined,
        timestamp: typeof m.timestamp === "string" ? m.timestamp : undefined,
        changes: Array.isArray(m.changes) ? m.changes : undefined,
        mail: Array.isArray(m.mail) ? m.mail : undefined,
        tasks: Array.isArray(m.tasks) ? m.tasks : undefined,
        proposals: Array.isArray(m.proposals) ? m.proposals : undefined,
      }));
      messageCacheRef.current.set(chatId, loaded);
      setMessages(loaded);
      setCurrentChatId(chatId);
      setCurrentEffort(chat.effort ?? "high");
      rememberChat(expertId, chatId);
      if (!cached) {
        setHistoryIndex(-1);
        stickToBottomRef.current = true;
        requestAnimationFrame(() => {
          const el = scrollRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        });
      }
    } catch (e) {
      console.error(e);
    }
  }

  async function startNewChat(expertId: string, navMode: "push" | "replace" = "replace") {
    const r = await fetch(`/api/chats/create?expertId=${encodeURIComponent(expertId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const meta: ChatMeta = await r.json();
    setMessages([]);
    setCurrentChatId(meta.id);
    setCurrentEffort(meta.effort ?? "high");
    rememberChat(expertId, meta.id);
    setHistoryIndex(-1);
    setChatsRefresh((k) => k + 1);
    if (navMode === "push") router.push(buildPath(expertId, meta.id));
    else router.replace(buildPath(expertId, meta.id));
    return meta.id;
  }

  async function deleteChatAction(chatId: string) {
    if (!selectedId) return;
    await fetch(
      `/api/chats/delete?expertId=${encodeURIComponent(selectedId)}&id=${encodeURIComponent(chatId)}`,
      { method: "DELETE" },
    );
    messageCacheRef.current.delete(chatId);
    // Updated here rather than reloaded: a reload would still see the deleted chat in the URL.
    setChats((cs) => cs.filter((c) => c.id !== chatId));
    if (currentChatId === chatId) {
      setCurrentChatId(null);
      setMessages([]);
      router.replace(buildPath(selectedId, null));
    }
  }

  async function renameChatAction(chatId: string, title: string) {
    if (!selectedId) return;
    await fetch(
      `/api/chats/rename?expertId=${encodeURIComponent(selectedId)}&id=${encodeURIComponent(chatId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      },
    );
    setChatsRefresh((k) => k + 1);
  }

  async function persistMessage(
    expertId: string,
    chatId: string,
    msg: { role: "user" | "assistant"; content: string; attachments?: AttachmentRef[]; changes?: FileChange[]; mail?: MailMessage[]; tasks?: TaskChange[]; proposals?: string[] },
  ) {
    try {
      await fetch(
        `/api/chats/append?expertId=${encodeURIComponent(expertId)}&id=${encodeURIComponent(chatId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(msg),
        },
      );
    } catch (e) {
      console.error("persist failed", e);
    }
  }

  // Scroll handling.
  //
  // Unstick IMMEDIATELY on user-initiated upward intent (wheel up, ArrowUp /
  // PageUp / Home, touch-drag downward). Otherwise during streaming the
  // smooth-follow rAF would yank the user back before the threshold check
  // could mark them non-sticky.
  //
  // Re-stick automatically only via the scroll event when the user has
  // scrolled back near the bottom on their own.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let touchStartY: number | null = null;

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) stickToBottomRef.current = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home") {
        stickToBottomRef.current = false;
      }
    };
    const onTouchStart = (e: TouchEvent) => {
      touchStartY = e.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (touchStartY == null) return;
      const y = e.touches[0]?.clientY;
      if (y != null && y - touchStartY > 4) {
        // finger moved DOWN on screen → list scrolls up → unstick
        stickToBottomRef.current = false;
      }
    };
    // Any move up unsticks, whatever caused it (wheel, trackpad, scrollbar drag): following the
    // reply only ever moves down. Re-stick only on a move down that reaches the bottom, so a small
    // scroll up near the bottom isn't undone by the next scroll event.
    let lastTop = el.scrollTop;
    const onScroll = () => {
      const top = el.scrollTop;
      const distanceFromBottom = el.scrollHeight - top - el.clientHeight;
      if (top < lastTop - 1) stickToBottomRef.current = false;
      else if (top > lastTop && distanceFromBottom < 30) stickToBottomRef.current = true;
      lastTop = top;
    };

    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  // Smooth follow-to-bottom: lerp 25% of remaining distance per frame.
  // Re-runs whenever new content arrives; if user scrolled away, bails.
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    if (rafRef.current != null) return; // already animating, will pick up new height
    const tick = () => {
      const el = scrollRef.current;
      if (!el || !stickToBottomRef.current) {
        rafRef.current = null;
        return;
      }
      const maxScroll = el.scrollHeight - el.clientHeight;
      const current = el.scrollTop;
      const delta = maxScroll - current;
      if (delta < 0.5) {
        el.scrollTop = maxScroll;
        rafRef.current = null;
        return;
      }
      el.scrollTop = current + delta * 0.25;
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [messages]);

  // Cleanup rAF on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // Cmd+K / Ctrl+K opens search palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function jumpToChat(targetExpertId: string, targetChatId: string) {
    router.push(buildPath(targetExpertId, targetChatId));
  }

  const expertById = useCallback(
    (id: string | null) => experts.find((e) => e.id === id),
    [experts],
  );

  function enqueue() {
    const text = formatReplies(replies, input);
    if (!text && pending.length === 0) return;
    if (queue.length >= MAX_QUEUE) {
      showToast(`Up to ${MAX_QUEUE} messages can wait in the queue`);
      return;
    }
    setQueue((q) => [...q, { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, text, files: pending }]);
    setInput("");
    setReplies(() => []);
    setPending([]);
    setHistoryIndex(-1);
    draftRef.current = "";
  }

  function removeQueued(id: string) {
    setQueue((q) => {
      const target = q.find((x) => x.id === id);
      target?.files.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl));
      return q.filter((x) => x.id !== id);
    });
  }

  function returnQueueToInput() {
    if (queue.length === 0) return;
    setInput((cur) => [...queue.map((q) => q.text), cur].filter((t) => t.trim()).join("\n\n"));
    setPending((p) => [...queue.flatMap((q) => q.files), ...p]);
    setQueue([]);
  }

  useEffect(() => {
    if (busy || queue.length === 0) return;
    const [next, ...rest] = queue;
    setQueue(rest);
    void send(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, queue]);

  async function send(queued?: QueuedMsg) {
    if (busy && !queued) {
      enqueue();
      return;
    }
    const text = queued ? queued.text.trim() : formatReplies(replies, input);
    const files = queued ? queued.files : pending;
    if (busy) return;
    if (!text && files.length === 0) return;

    setBusy(true);
    const { shown, setShown, setChat } = startStream(currentChatId);
    primeAudio();
    if (!queued) {
      setInput("");
      setReplies(() => []);
      setReplyEditor(null);
      setHistoryIndex(-1);
      draftRef.current = "";
    }
    stickToBottomRef.current = true;
    const streamBatch = createFrameBatcher();
    let ctl: AbortController | null = null;

    try {
      const expertId = selectedId;
      if (!expertId) throw new Error("No expert selected");

      // Make sure we have a chat to persist into BEFORE upload (need chatId for path).
      let chatId = currentChatId;
      if (!chatId) {
        chatId = await startNewChat(expertId);
      }
      setChat(chatId);

      // Upload pending attachments first (so we have on-disk paths to reference).
      let attachments: AttachmentRef[] = [];
      if (files.length > 0) {
        try {
          attachments = await uploadFiles(expertId, chatId, files);
          if (!queued) setPending([]);
        } catch (e) {
          showToast((e as Error).message);
          if (queued) {
            setInput((cur) => [queued.text, cur].filter((t) => t.trim()).join("\n\n"));
            setPending((p) => [...queued.files, ...p]);
          }
          if (shown()) setBusy(false);
          return;
        }
      }

      const userMsg: Msg = {
        role: "user",
        content: text,
        attachments: attachments.length ? attachments : undefined,
        timestamp: new Date().toISOString(),
      };
      setShown((m) => [...m, userMsg]);
      markArchived(chatId, false);

      const history = [...messages, userMsg].map((m) => ({
        role: m.role,
        content: m.content,
        attachments: m.attachments,
        timestamp: m.timestamp,
        mail: m.mail,
      }));

      // Persist user message immediately.
      void persistMessage(expertId, chatId, { role: "user", content: text, attachments });

      let live: LiveState = makeInitialLive();
      setShown((m) => [...m, { role: "assistant", content: "", expertId: expertId!, toolEvents: [], timestamp: new Date().toISOString(), live }]);

      ctl = new AbortController();
      abortRef.current = ctl;
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expertId, chatId, messages: history, effort: currentEffort }),
        signal: ctl.signal,
      });

      if (!res.ok || !res.body) throw new Error(`Chat failed: ${res.status} ${await res.text().catch(() => "")}`.trim());

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let acc = "";
      const activity: Activity = { thinking: "", tools: [] };
      let changes: FileChange[] | undefined;
      let mail: MailMessage[] | undefined;
      let tasks: TaskChange[] | undefined;
      let proposals: string[] | undefined;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let evt: any;
          try {
            evt = JSON.parse(line);
          } catch {
            continue;
          }
          if (evt.type === "text") {
            acc += evt.delta ?? "";
          } else if (evt.type === "thinking_delta") {
            activity.thinking += evt.delta ?? "";
          } else if (evt.type === "tool_use") {
            activity.tools.push({ id: evt.id, name: evt.name, input: evt.input });
          } else if (evt.type === "tool_result") {
            const tool = activity.tools.find((t) => t.id === evt.toolUseId);
            if (tool) {
              tool.result = evt.content;
              tool.isError = evt.isError;
              // If the model just modified a memory file, refresh the panel live.
              if (!evt.isError && (tool.name === "Write" || tool.name === "Edit")) {
                setMemoryRefreshKey((k) => k + 1);
              }
            }
          } else if (evt.type === "changes") {
            changes = Array.isArray(evt.changes) ? evt.changes : undefined;
          } else if (evt.type === "mail") {
            mail = Array.isArray(evt.messages) ? evt.messages : undefined;
          } else if (evt.type === "tasks") {
            tasks = Array.isArray(evt.changes) ? evt.changes : undefined;
          } else if (evt.type === "proposals") {
            proposals = Array.isArray(evt.ids) ? evt.ids : undefined;
          } else if (evt.type === "error") {
            acc += `\n\n[error: ${evt.message}]`;
          }
          live = applyEventToLive(live, evt);
          const snapshot = {
            content: acc,
            activity: { thinking: activity.thinking, tools: [...activity.tools] },
            live,
            changes,
            mail,
            tasks,
            proposals,
          };
          streamBatch.schedule(() => setShown((m) => {
            const copy = [...m];
            copy[copy.length - 1] = { ...copy[copy.length - 1], ...snapshot };
            return copy;
          }));
        }
      }
      streamBatch.flush();

      setShown((m) => {
        const copy = [...m];
        if (copy.length && copy[copy.length - 1].role === "assistant") {
          copy[copy.length - 1] = { ...copy[copy.length - 1], live: undefined };
        }
        return copy;
      });

      // Persist assistant message (text only — activity is live-only, not persisted).
      if (acc || changes || tasks || proposals) await persistMessage(expertId, chatId, { role: "assistant", content: acc, changes, mail, tasks, proposals });
      if (acc && chimeOn) playChime();
      // Refresh chat list (for updated title / timestamp).
      setChatsRefresh((k) => k + 1);
      setMailTick((k) => k + 1);
      if (tasks) setTasksTick((k) => k + 1);
    } catch (err) {
      streamBatch.flush();
      const e = err as Error;
      const aborted = e.name === "AbortError" || (typeof DOMException !== "undefined" && e instanceof DOMException && e.name === "AbortError");
      if (aborted) {
        // Stopped by user — keep whatever streamed in. Persist if we got anything.
        const partial = (messages[messages.length - 0] as Msg | undefined); // placeholder, we look at state via setMessages closure
        const last = messages.at(-1);
        // We rely on the latest state in setMessages. Fetch the final acc from state via setMessages callback.
        setShown((m) => {
          const copy = [...m];
          if (copy.length && copy[copy.length - 1].role === "assistant") {
            const c = copy[copy.length - 1].content;
            if (c || copy[copy.length - 1].changes || copy[copy.length - 1].tasks || copy[copy.length - 1].proposals) {
              copy[copy.length - 1] = { ...copy[copy.length - 1], content: c + " ⏹", live: undefined };
              const eId = copy[copy.length - 1].expertId;
              const cId = currentChatId;
              if (eId && cId) {
                void persistMessage(eId, cId, { role: "assistant", content: c + " ⏹", changes: copy[copy.length - 1].changes, tasks: copy[copy.length - 1].tasks, proposals: copy[copy.length - 1].proposals });
              }
            } else {
              // Nothing streamed → drop the empty placeholder.
              copy.pop();
            }
          }
          return copy;
        });
      } else {
        setShown((m) => [
          ...m,
          { role: "assistant", content: `[error] ${e.message}` },
        ]);
      }
    } finally {
      if (abortRef.current === ctl) abortRef.current = null;
      if (shown()) setBusy(false);
      setMemoryRefreshKey((k) => k + 1);
    }
  }

  function stopGeneration() {
    returnQueueToInput();
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }

  // ===== Attachments =====

  function showToast(msg: string, kind: "error" | "success" = "error") {
    const shown = { msg, kind };
    setToast(shown);
    setTimeout(() => setToast((t) => (t === shown ? null : t)), kind === "success" ? 2500 : 4000);
  }

  function addFiles(files: FileList | File[]) {
    const next: PendingFile[] = [];
    for (const f of Array.from(files)) {
      if (!isAllowedFile(f)) {
        showToast(`Unsupported type: ${f.name} (${f.type || "unknown"})`);
        continue;
      }
      if (f.size > MAX_BYTES) {
        showToast(`Too large: ${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB > 5 MB)`);
        continue;
      }
      // HEIC has no browser preview outside Safari; the chip shows "HEIC" instead.
      const isHeic = /^image\/hei[cf]$/.test(f.type) || /\.hei[cf]$/i.test(f.name);
      const previewUrl = f.type.startsWith("image/") && !isHeic ? URL.createObjectURL(f) : null;
      next.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file: f, previewUrl });
    }
    if (next.length > 0) setPending((p) => [...p, ...next]);
  }

  function removePending(id: string) {
    setPending((p) => {
      const target = p.find((x) => x.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return p.filter((x) => x.id !== id);
    });
  }

  async function uploadFiles(expertId: string, chatId: string, files: PendingFile[]): Promise<AttachmentRef[]> {
    const out: AttachmentRef[] = [];
    for (const p of files) {
      const fd = new FormData();
      fd.append("file", p.file);
      const r = await fetch(
        `/api/attachments/upload?expertId=${encodeURIComponent(expertId)}&chatId=${encodeURIComponent(chatId)}`,
        { method: "POST", body: fd },
      );
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error || `upload failed (${r.status}) for ${p.file.name}`);
      }
      const meta: AttachmentRef = await r.json();
      out.push(meta);
    }
    for (const p of files) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
    return out;
  }

  function userMessages(): string[] {
    return messages.filter((m) => m.role === "user").map((m) => m.content);
  }

  function startEdit(index: number) {
    if (busy) return;
    if (messages[index]?.role !== "user") return;
    setEditingIndex(index);
    setEditDraft(messages[index].content);
  }

  function cancelEdit() {
    setEditingIndex(null);
    setEditDraft("");
  }

  async function resendFrom(atIndex: number, newContent: string) {
    if (busy) return;
    const expertId = selectedId;
    if (!expertId || !currentChatId) return;

    markArchived(currentChatId, false);
    // Truncate locally: keep [0..idx-1], place new content at idx, drop rest.
    const newMessages: Msg[] = [
      ...messages.slice(0, atIndex),
      { ...messages[atIndex], content: newContent },
    ];
    setMessages(newMessages);

    // Persist truncate+replace on disk.
    try {
      await fetch(
        `/api/chats/edit?expertId=${encodeURIComponent(expertId)}&id=${encodeURIComponent(currentChatId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ atIndex, newContent }),
        },
      );
    } catch (e) {
      console.error("edit persist failed", e);
    }

    // Stream a fresh assistant reply from the new history.
    setBusy(true);
    const { shown, setShown } = startStream(currentChatId);
    primeAudio();
    stickToBottomRef.current = true;
    const streamBatch = createFrameBatcher();
    let ctl: AbortController | null = null;
    let live: LiveState = makeInitialLive();
    setShown((m) => [...m, { role: "assistant", content: "", expertId, toolEvents: [], timestamp: new Date().toISOString(), live }]);

    try {
      const history = newMessages.map((m) => ({ role: m.role, content: m.content, attachments: m.attachments, timestamp: m.timestamp, mail: m.mail }));
      ctl = new AbortController();
      abortRef.current = ctl;
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expertId, chatId: currentChatId, messages: history, effort: currentEffort }),
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) throw new Error(`Chat failed: ${res.status} ${await res.text().catch(() => "")}`.trim());

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let acc = "";
      const activity: Activity = { thinking: "", tools: [] };
      let changes: FileChange[] | undefined;
      let mail: MailMessage[] | undefined;
      let tasks: TaskChange[] | undefined;
      let proposals: string[] | undefined;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let evt: any;
          try { evt = JSON.parse(line); } catch { continue; }
          if (evt.type === "text") acc += evt.delta ?? "";
          else if (evt.type === "thinking_delta") activity.thinking += evt.delta ?? "";
          else if (evt.type === "tool_use") activity.tools.push({ id: evt.id, name: evt.name, input: evt.input });
          else if (evt.type === "tool_result") {
            const t = activity.tools.find((x) => x.id === evt.toolUseId);
            if (t) {
              t.result = evt.content;
              t.isError = evt.isError;
              if (!evt.isError && (t.name === "Write" || t.name === "Edit")) {
                setMemoryRefreshKey((k) => k + 1);
              }
            }
          }
          else if (evt.type === "changes") changes = Array.isArray(evt.changes) ? evt.changes : undefined;
          else if (evt.type === "mail") mail = Array.isArray(evt.messages) ? evt.messages : undefined;
          else if (evt.type === "tasks") tasks = Array.isArray(evt.changes) ? evt.changes : undefined;
          else if (evt.type === "proposals") proposals = Array.isArray(evt.ids) ? evt.ids : undefined;
          else if (evt.type === "error") acc += `\n\n[error: ${evt.message}]`;
          live = applyEventToLive(live, evt);
          const snapshot = {
            content: acc,
            activity: { thinking: activity.thinking, tools: [...activity.tools] },
            live,
            changes,
            mail,
            tasks,
            proposals,
          };
          streamBatch.schedule(() => setShown((m) => {
            const copy = [...m];
            copy[copy.length - 1] = { ...copy[copy.length - 1], ...snapshot };
            return copy;
          }));
        }
      }
      streamBatch.flush();

      setShown((m) => {
        const copy = [...m];
        if (copy.length && copy[copy.length - 1].role === "assistant") {
          copy[copy.length - 1] = { ...copy[copy.length - 1], live: undefined };
        }
        return copy;
      });

      if (acc || changes || tasks || proposals) await persistMessage(expertId, currentChatId, { role: "assistant", content: acc, changes, mail, tasks, proposals });
      if (acc && chimeOn) playChime();
      setChatsRefresh((k) => k + 1);
      setMailTick((k) => k + 1);
      if (tasks) setTasksTick((k) => k + 1);
    } catch (err) {
      streamBatch.flush();
      const e = err as Error;
      const aborted = e.name === "AbortError" || (typeof DOMException !== "undefined" && e instanceof DOMException && e.name === "AbortError");
      if (aborted) {
        setShown((m) => {
          const copy = [...m];
          if (copy.length && copy[copy.length - 1].role === "assistant") {
            const c = copy[copy.length - 1].content;
            if (c || copy[copy.length - 1].changes || copy[copy.length - 1].tasks || copy[copy.length - 1].proposals) {
              copy[copy.length - 1] = { ...copy[copy.length - 1], content: c + " ⏹", live: undefined };
              const eId = copy[copy.length - 1].expertId;
              if (eId && currentChatId) {
                void persistMessage(eId, currentChatId, { role: "assistant", content: c + " ⏹", changes: copy[copy.length - 1].changes, tasks: copy[copy.length - 1].tasks, proposals: copy[copy.length - 1].proposals });
              }
            } else {
              copy.pop();
            }
          }
          return copy;
        });
      } else {
        setShown((m) => [
          ...m,
          { role: "assistant", content: `[error] ${e.message}` },
        ]);
      }
    } finally {
      if (abortRef.current === ctl) abortRef.current = null;
      if (shown()) setBusy(false);
      setMemoryRefreshKey((k) => k + 1);
    }
  }

  async function saveEdit() {
    if (editingIndex === null) return;
    const newContent = editDraft.trim();
    if (!newContent) return cancelEdit();
    const idx = editingIndex;
    setEditingIndex(null);
    setEditDraft("");
    await resendFrom(idx, newContent);
  }

  async function changeEffort(effort: Effort) {
    setCurrentEffort(effort);
    if (selectedId && currentChatId) {
      try {
        await fetch(
          `/api/chats/effort?expertId=${encodeURIComponent(selectedId)}&id=${encodeURIComponent(currentChatId)}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ effort }),
          },
        );
      } catch (e) {
        console.error("effort persist failed", e);
      }
    }
  }

  async function saveSettings(patch: { expertModel?: string; chime?: boolean }) {
    try {
      const r = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error(await r.text());
      return (await r.json()) as { expertModel: string; chime: boolean };
    } catch (e) {
      console.error("settings persist failed", e);
      showToast("Couldn't save model setting");
      return null;
    }
  }

  async function changeExpertModel(model: string) {
    const s = await saveSettings({ expertModel: model });
    if (s) setExperts((list) => list.map((e) => (e.modelOverride ? e : { ...e, model: s.expertModel })));
  }

  // From home, the expert that's already selected goes back to its open chat; any other
  // expert opens its default chat once its chat list loads.
  function openExpert(id: string) {
    router.push(buildPath(id, id === selectedId ? currentChatId : null));
  }

  // Answers to parts of a reply (see Replies.tsx), kept per chat until sent.
  const [repliesState, setRepliesState] = useState<{ chatId: string | null; list: Reply[] }>({ chatId: null, list: [] });
  const replies = repliesState.chatId === currentChatId ? repliesState.list : NO_REPLIES;
  const [replyEditor, setReplyEditor] = useState<EditorState | null>(null);
  const [selectionReply, setSelectionReply] = useState<{ msgIndex: number; quote: string; top: number; left: number } | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const selectionShownRef = useRef(false);
  selectionShownRef.current = selectionReply !== null;

  useEffect(() => {
    if (repliesState.chatId !== currentChatId) {
      setRepliesState({ chatId: currentChatId, list: currentChatId ? loadReplies(currentChatId) : [] });
      setReplyEditor(null);
    }
  }, [currentChatId, repliesState.chatId]);

  function setReplies(update: (list: Reply[]) => Reply[]) {
    setRepliesState((st) => (st.chatId ? { ...st, list: update(st.list) } : st));
  }

  useEffect(() => {
    if (repliesState.chatId) saveReplies(repliesState.chatId, repliesState.list);
  }, [repliesState]);

  useEffect(() => {
    const ranges: Range[] = [];
    for (const r of replies) {
      const root = replyRoot(scrollRef.current, r.msgIndex);
      const range = root && findTextRange(root, r.quote);
      if (range) ranges.push(range);
    }
    paintHighlight("reply-answered", ranges);
  }, [replies, messages]);

  function editorWidth() {
    return Math.min(420, contentRef.current?.clientWidth ?? 420);
  }

  function openReplyEditor(msgIndex: number, quote: string, range: Range) {
    const box = contentRef.current;
    if (!box) return;
    const rect = range.getBoundingClientRect();
    const boxRect = box.getBoundingClientRect();
    const width = editorWidth();
    const existing = replies.find((r) => r.msgIndex === msgIndex && normalizeQuote(r.quote) === normalizeQuote(quote));
    setSelectionReply(null);
    setReplyEditor({
      msgIndex,
      quote,
      answer: existing?.answer ?? "",
      replyId: existing?.id,
      top: rect.bottom - boxRect.top + 6,
      left: Math.max(0, Math.min(rect.left - boxRect.left, box.clientWidth - width)),
    });
  }

  const replyEditorRef = useRef(replyEditor);
  replyEditorRef.current = replyEditor;
  const saveReplyFromEditor = useCallback((answer: string) => {
    const ed = replyEditorRef.current;
    const text = answer.trim();
    setReplyEditor(null);
    if (!ed || !text) return;
    setReplies((list) =>
      ed.replyId
        ? list.map((r) => (r.id === ed.replyId ? { ...r, answer: text } : r))
        : [...list, { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, msgIndex: ed.msgIndex, quote: ed.quote, answer: text }],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const closeReplyEditor = useCallback(() => setReplyEditor(null), []);

  function scrollToRange(range: Range) {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = false;
    const top = el.scrollTop + range.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 3;
    el.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    paintHighlight("reply-flash", [range]);
    setTimeout(() => paintHighlight("reply-flash", []), 1600);
  }

  function openReply(r: Reply) {
    const root = replyRoot(scrollRef.current, r.msgIndex);
    const range = root && findTextRange(root, r.quote);
    if (!range) {
      showToast("The quoted text isn't in this chat any more");
      return;
    }
    scrollToRange(range);
    openReplyEditor(r.msgIndex, r.quote, range);
  }

  // A quote in the user's own message: back to the latest earlier reply that has the text.
  function jumpToQuote(fromIndex: number, quote: string) {
    for (let i = fromIndex - 1; i >= 0; i--) {
      if (messages[i]?.role !== "assistant") continue;
      const root = replyRoot(scrollRef.current, i);
      const range = root && findTextRange(root, quote);
      if (range) {
        scrollToRange(range);
        return;
      }
    }
  }

  function handleMessagesClick(e: React.MouseEvent) {
    const target = e.target as HTMLElement;
    const msgEl = target.closest<HTMLElement>("[data-msg]");
    if (!msgEl) return;
    const msgIndex = Number(msgEl.dataset.msg);
    const mark = target.closest<HTMLElement>("[data-reply-mark]");
    if (mark) {
      const range = document.createRange();
      range.selectNodeContents(mark);
      openReplyEditor(msgIndex, normalizeQuote(mark.textContent ?? ""), range);
      return;
    }
    const quote = target.closest<HTMLElement>("[data-quote]");
    if (quote?.dataset.quote) jumpToQuote(msgIndex, quote.dataset.quote);
  }

  // Selecting text in a reply shows a "Reply" button under the selection, once the selection
  // is done: on mouse/finger release, or after a pause for keyboard and iOS handle drags.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pointerDown = false;
    const evaluate = () => {
      const sel = window.getSelection();
      const box = contentRef.current;
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !box) return setSelectionReply(null);
      const range = sel.getRangeAt(0);
      const rootOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>("[data-reply-root]") ?? null;
      const root = rootOf(range.startContainer);
      if (!root || root !== rootOf(range.endContainer) || !box.contains(root)) return setSelectionReply(null);
      const msgEl = root.closest<HTMLElement>("[data-msg]");
      const quote = normalizeQuote(sel.toString());
      if (!msgEl || !quote) return setSelectionReply(null);
      const rect = range.getBoundingClientRect();
      const boxRect = box.getBoundingClientRect();
      setSelectionReply({
        msgIndex: Number(msgEl.dataset.msg),
        quote,
        top: rect.bottom - boxRect.top + 6,
        left: Math.max(0, Math.min(rect.left - boxRect.left, box.clientWidth - 90)),
      });
    };
    // selectionchange also arrives just after the release, so outside a drag the button stays
    // until the selection has settled, instead of hiding and coming back.
    const onChange = () => {
      clearTimeout(timer);
      if (!pointerDown) timer = setTimeout(evaluate, 350);
    };
    const onDown = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.("[data-selection-reply]")) return;
      pointerDown = true;
      // Only when the button shows: a state update on every event would render the panel.
      if (selectionShownRef.current) setSelectionReply(null);
    };
    const onUp = () => {
      if (!pointerDown) return;
      pointerDown = false;
      clearTimeout(timer);
      timer = setTimeout(evaluate, 0);
    };
    document.addEventListener("selectionchange", onChange);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
    };
  }, []);

  function replyToSelection() {
    const sel = window.getSelection();
    if (!selectionReply || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0).cloneRange();
    sel.removeAllRanges();
    openReplyEditor(selectionReply.msgIndex, selectionReply.quote, range);
  }

  function checkMailbox() {
    void send({ id: `mailbox-${Date.now()}`, text: MAILBOX_MESSAGE, files: [] });
  }

  // Approved proposals may have changed an expert (its description in the list) or memory.
  function handleProposalsDecided() {
    setMemoryRefreshKey((k) => k + 1);
    fetch("/api/experts").then((r) => r.json()).then((list: Expert[]) => setExperts(list)).catch(console.error);
  }

  async function handleExpertSaved() {
    setEditExpertOpen(false);
    showToast("Expert saved", "success");
    try {
      const list: Expert[] = await (await fetch("/api/experts")).json();
      setExperts(list);
    } catch (e) {
      console.error(e);
    }
  }

  async function handleExpertCreated(id: string) {
    setNewExpertOpen(false);
    try {
      const list: Expert[] = await (await fetch("/api/experts")).json();
      setExperts(list);
    } catch (e) {
      console.error(e);
    }
    router.push(buildPath(id, null));
  }

  async function toggleChime(on: boolean) {
    setChimeOn(on);
    if (on) {
      primeAudio();
      playChime(); // a preview, so you hear what you turned on
    }
    const s = await saveSettings({ chime: on });
    if (s) setChimeOn(s.chime);
  }

  async function regenerateAt(idx: number) {
    if (busy) return;
    const msg = messages[idx];
    if (!msg || msg.role !== "user") return;
    await resendFrom(idx, msg.content);
  }

  function isCursorOnFirstLine(ta: HTMLTextAreaElement): boolean {
    const beforeCursor = ta.value.slice(0, ta.selectionStart ?? 0);
    return !beforeCursor.includes("\n");
  }

  function isCursorOnLastLine(ta: HTMLTextAreaElement): boolean {
    const afterCursor = ta.value.slice(ta.selectionEnd ?? ta.value.length);
    return !afterCursor.includes("\n");
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !touch) {
      e.preventDefault();
      send();
      return;
    }
    if (e.key === "Escape" && historyIndex !== -1) {
      e.preventDefault();
      setInput(draftRef.current);
      setHistoryIndex(-1);
      return;
    }
    if (e.key === "ArrowUp" && isCursorOnFirstLine(e.currentTarget)) {
      const userMsgs = userMessages();
      if (userMsgs.length === 0) return;
      e.preventDefault();
      if (historyIndex === -1) draftRef.current = input;
      const newIndex = Math.min(userMsgs.length - 1, historyIndex + 1);
      setHistoryIndex(newIndex);
      setInput(userMsgs[userMsgs.length - 1 - newIndex]);
      return;
    }
    if (e.key === "ArrowDown" && isCursorOnLastLine(e.currentTarget) && historyIndex !== -1) {
      const userMsgs = userMessages();
      e.preventDefault();
      const newIndex = historyIndex - 1;
      if (newIndex < 0) {
        setHistoryIndex(-1);
        setInput(draftRef.current);
      } else {
        setHistoryIndex(newIndex);
        setInput(userMsgs[userMsgs.length - 1 - newIndex]);
      }
    }
  }

  const activeExpert = expertById(selectedId);
  const activeColors = activeExpert ? expertColorClasses(activeExpert.id, activeExpert.color) : null;
  // Memoised: a new object would re-render every (memoised) Message through the context.
  const assignedColors = useMemo(() => Object.fromEntries(experts.map((e) => [e.id, e.color ?? null])), [experts]);
  const memoryHostExpert = expertById(selectedId);

  const tokenCount = estimateTokens(messages);

  const currentChat = chats.find((c) => c.id === currentChatId) ?? null;
  const unreadHere = selectedId ? mailSummary.unread[selectedId] ?? 0 : 0;

  // A new, empty chat of an expert with unread mail starts by checking the mailbox, once per chat.
  // The chat list's count (not the messages, empty while a chat loads) says the chat is empty.
  const mailboxCheckedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!currentChatId || unreadHere === 0 || busy || messages.length > 0) return;
    if (homeOpen || archiveOpen || mailOpen || tasksOpen) return;
    if (currentChat?.msgCount !== 0 || mailboxCheckedRef.current.has(currentChatId)) return;
    mailboxCheckedRef.current.add(currentChatId);
    checkMailbox();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentChatId, currentChat?.msgCount, unreadHere, busy, messages.length, homeOpen, archiveOpen, mailOpen, tasksOpen]);
  const menuButton = <MenuButton onClick={() => setNavOpen(true)} dot={mailSummary.newCount > 0 || tasksDue > 0} />;

  return (
    <ExpertColorsProvider value={assignedColors}>
      <div className="flex h-dvh">
        <div ref={drawerRef} className={`${navOpen ? "fixed inset-0 z-40 flex touch-pan-y" : "hidden"} md:static md:z-auto md:flex md:touch-auto`}>
          <ExpertSidebar
            experts={experts}
            expertsLoading={expertsLoading}
            selectedId={selectedId}
            onSelect={(id) => { setNavOpen(false); closeSideViews(); if (homeOpen) openExpert(id); else router.push(buildPath(id, null)); }}
            onHome={() => { setNavOpen(false); closeSideViews(); if (!homeOpen) router.push("/home"); }}
            chime={chimeOn}
            onToggleChime={toggleChime}
            onNewExpert={() => { setNavOpen(false); setNewExpertOpen(true); }}
            chats={chats}
            currentChatId={currentChatId}
            onSelectChat={(chatId) => { setNavOpen(false); closeSideViews(); if (selectedId) router.push(buildPath(selectedId, chatId)); }}
            onNewChat={() => { setNavOpen(false); closeSideViews(); if (selectedId) void startNewChat(selectedId, "push"); }}
            onDeleteChat={deleteChatAction}
            onRenameChat={renameChatAction}
            onSearch={() => { setNavOpen(false); setSearchOpen(true); }}
            mailOpen={mailOpen}
            mailNew={mailSummary.newCount}
            mailUnread={mailSummary.unread}
            onToggleMail={() => { setNavOpen(false); setMailboxOpen(!mailOpen); }}
            tasksOpen={tasksOpen}
            tasksDue={tasksDue}
            onToggleTasks={() => { setNavOpen(false); setTaskListOpen(!tasksOpen); }}
            archiveOpen={archiveOpen}
            onToggleArchive={() => { setNavOpen(false); setArchiveListOpen(!archiveOpen); }}
            onClose={() => setNavOpen(false)}
          />
          <div className="flex-1 bg-black/50 backdrop-blur-[1px] md:hidden" onClick={() => setNavOpen(false)} aria-hidden />
        </div>

        {homeOpen ? (
          <HomeView experts={experts} onOpen={openExpert} menu={menuButton} />
        ) : mailOpen ? (
          <MailView refreshKey={mailTick} onClose={() => setMailboxOpen(false)} onChanged={() => setMailTick((k) => k + 1)} menu={menuButton} />
        ) : tasksOpen ? (
          <TasksView refreshKey={tasksTick} onClose={() => setTaskListOpen(false)} onChanged={() => setTasksTick((k) => k + 1)} menu={menuButton} />
        ) : archiveOpen && activeExpert ? (
          <ArchiveView
            expertName={activeExpert.name}
            chats={chats}
            onOpen={(chatId) => router.push(buildPath(activeExpert.id, chatId))}
            onRestore={(chatId) => void archiveChatAction(chatId, false)}
            onClose={() => setArchiveListOpen(false)}
            menu={menuButton}
          />
        ) : (

        <main className="flex-1 flex flex-col min-w-0 chat-surface">
          <header className="border-b border-blend px-3 md:px-6 h-14 md:h-16 flex items-center gap-2.5 md:gap-3">
            {menuButton}
            {activeExpert && activeColors ? (
              <>
                <ExpertAvatar
                  id={activeExpert.id}
                  name={activeExpert.name}
                  className="shrink-0 w-8 h-8 md:w-9 md:h-9 rounded-lg shadow-elev-1"
                  textSizeClass="text-[11.5px]"
                />
                <div className="min-w-0 text-[15px] leading-tight">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <div className="font-medium text-ink-100 truncate">{activeExpert.name}</div>
                    <button
                      onClick={() => setEditExpertOpen(true)}
                      aria-label="Edit expert"
                      title="Edit expert"
                      className="shrink-0 p-1 -m-0.5 rounded text-ink-500 hover:text-ink-100 hover:bg-ink-900 transition"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                  </div>
                  <div className="hidden md:block text-[11px] text-ink-500 mt-0.5">
                    Talking to expert
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1.5 md:gap-2">
                  {currentChat && (
                    <button
                      onClick={() => void archiveChatAction(currentChat.id, !currentChat.archivedAt)}
                      disabled={busy}
                      aria-pressed={!!currentChat.archivedAt}
                      className={`p-1.5 rounded-md transition disabled:opacity-50 ${
                        currentChat.archivedAt
                          ? "bg-accent-500/15 text-accent-300"
                          : "text-ink-400 hover:text-ink-100 hover:bg-ink-900"
                      }`}
                      title={currentChat.archivedAt ? "Archived · click to restore it to the list" : "Archive this chat"}
                      aria-label={currentChat.archivedAt ? "Restore chat" : "Archive chat"}
                    >
                      <ArchiveIcon size={15} />
                    </button>
                  )}
                  <RemoteButton expertId={activeExpert.id} chatId={currentChat?.id ?? null} />
                  <EffortPill effort={currentEffort} onChange={changeEffort} disabled={busy} />
                  <div className="hidden md:block">
                    <ModelPill
                      model={activeExpert.model}
                      onChange={activeExpert.modelOverride ? undefined : changeExpertModel}
                      heading="Model for all experts"
                      disabled={busy}
                    />
                  </div>
                  <button
                    onClick={() => setMemoryOpen((v) => !v)}
                    className={`p-1.5 rounded-md transition ${
                      memoryOpen
                        ? "bg-accent-500/15 text-accent-300"
                        : "text-ink-400 hover:text-ink-100 hover:bg-ink-900"
                    }`}
                    aria-label="Toggle memory panel"
                    title={memoryOpen ? "Hide memory" : "Show memory"}
                  >
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 2h7l3 3v9H3V2z" />
                      <path d="M10 2v4h3" />
                      <path d="M5.5 8.5h5M5.5 11h5" />
                    </svg>
                  </button>
                </div>
              </>
            ) : (
              <div className="text-sm text-ink-400">
                No expert selected
              </div>
            )}
          </header>

          <div ref={scrollRef} onClick={handleMessagesClick} className="flex-1 overflow-y-auto px-3 md:px-6 py-4 md:py-6">
            <div ref={contentRef} className="max-w-3xl mx-auto relative">
              {messages.length === 0 && activeExpert && activeColors && (
                <div className="text-center mt-10 md:mt-20 animate-fade-up">
                  <div className="relative inline-block mb-6">
                    <ExpertAvatar
                      id={activeExpert.id}
                      name={activeExpert.name}
                      className="w-16 h-16 rounded-2xl shadow-elev-3 ring-4 ring-white/[0.04]"
                      textSizeClass="text-[15px]"
                    />
                    <span className={`absolute inset-0 rounded-2xl ${activeColors.bg} opacity-25 blur-xl -z-10`} />
                  </div>
                  <h2 className="text-[22px] font-semibold tracking-tight text-ink-100 mb-2">
                    {activeExpert.name}
                  </h2>
                  <p className="text-ink-400 text-[13.5px] max-w-md mx-auto leading-relaxed">
                    {activeExpert.description}
                  </p>
                  <div className="mt-7 hidden md:inline-flex items-center gap-1.5 text-[11px] text-ink-500 px-3 py-1.5 rounded-full bg-ink-900 border border-blend">
                    <kbd className="font-mono text-[10px] text-ink-300">↵</kbd>
                    <span>send</span>
                    <span className="text-ink-700">·</span>
                    <kbd className="font-mono text-[10px] text-ink-300">⇧↵</kbd>
                    <span>new line</span>
                    <span className="text-ink-700">·</span>
                    <kbd className="font-mono text-[10px] text-ink-300">↑↓</kbd>
                    <span>history</span>
                  </div>
                </div>
              )}
              {messages.map((m, i) => (
                <div key={i} data-msg={i}>
                <Message
                  role={m.role}
                  content={m.content}
                  expertId={m.expertId}
                  expertName={
                    m.role === "assistant" ? expertById(m.expertId ?? null)?.name : undefined
                  }
                  toolEvents={m.toolEvents}
                  activity={m.activity}
                  live={m.live}
                  attachments={m.attachments}
                  changes={m.changes}
                  mail={m.mail}
                  tasks={m.tasks}
                  proposals={m.proposals}
                  onProposalsDecided={handleProposalsDecided}
                  editable={m.role === "user" && !busy}
                  isEditing={editingIndex === i}
                  editDraft={editingIndex === i ? editDraft : ""}
                  onStartEdit={() => startEdit(i)}
                  onCancelEdit={cancelEdit}
                  onSaveEdit={saveEdit}
                  onEditDraftChange={setEditDraft}
                  onRegenerate={() => regenerateAt(i)}
                />
                </div>
              ))}
              {selectionReply && !replyEditor && (
                <button
                  data-selection-reply
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={replyToSelection}
                  className="absolute z-30 flex items-center gap-1 text-[12px] font-medium text-white bg-gradient-to-br from-accent-400 to-accent-600 hover:from-accent-300 hover:to-accent-500 px-2.5 py-1 rounded-lg shadow-elev-3 transition"
                  style={{ top: selectionReply.top, left: selectionReply.left }}
                >
                  ↳ Reply
                </button>
              )}
              {replyEditor && (
                <ReplyEditor
                  key={`${replyEditor.msgIndex}:${replyEditor.quote}`}
                  state={replyEditor}
                  width={editorWidth()}
                  onSave={saveReplyFromEditor}
                  onDelete={() => {
                    const id = replyEditor.replyId;
                    setReplies((list) => list.filter((r) => r.id !== id));
                    setReplyEditor(null);
                  }}
                  onClose={closeReplyEditor}
                />
              )}
              {currentChat?.archivedAt && !busy && (
                <div className="flex items-center gap-3 mt-2 mb-1 text-[11px] uppercase tracking-wider text-ink-500 font-semibold">
                  <span className="flex-1 h-px bg-ink-850" />
                  <span className="flex items-center gap-1.5" title="Not in the sidebar list. Writing a message brings it back.">
                    <ArchiveIcon size={12} />
                    Archived
                  </span>
                  <span className="flex-1 h-px bg-ink-850" />
                </div>
              )}
            </div>
          </div>

          <div
            className={`border-t border-blend px-3 md:px-6 pt-3 pb-2 md:py-5 transition-colors ${dragOver ? "bg-accent-500/5" : ""}`}
            onDragOver={(e) => {
              if (!Array.from(e.dataTransfer.types).includes("Files")) return;
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={(e) => {
              // Only un-highlight when leaving the wrapper (not entering a child)
              if (e.currentTarget === e.target) setDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files.length > 0) addFiles(e.dataTransfer.files);
            }}
          >
            <div className="max-w-3xl mx-auto">
              {unreadHere > 0 && messages.length > 0 && !busy && (
                <div className="mb-2 flex items-center gap-2 rounded-xl border border-accent-500/40 bg-accent-500/10 px-3 py-1.5">
                  <span className="text-accent-200 shrink-0"><MailIcon size={12} /></span>
                  <span className="text-[12.5px] text-ink-200 flex-1 min-w-0 truncate">
                    {unreadHere} new {unreadHere === 1 ? "message" : "messages"} from other experts
                  </span>
                  <button
                    onClick={checkMailbox}
                    className="shrink-0 text-[12px] font-medium text-accent-100 hover:text-white hover:bg-accent-500/20 px-2.5 py-1 rounded-md transition"
                  >
                    Check your mailbox
                  </button>
                </div>
              )}
              {queue.length > 0 && (
                <div className="mb-2 rounded-xl border border-ink-800 bg-ink-925 overflow-hidden">
                  <div className="px-3 py-1 text-[10.5px] uppercase tracking-wider text-ink-400 font-semibold border-b border-ink-850">
                    Queued · sent after the reply
                  </div>
                  {queue.map((q, i) => (
                    <div key={q.id} className="flex items-center gap-2 px-3 py-1.5 border-b border-ink-850 last:border-b-0">
                      <span className="text-[11px] font-mono text-ink-500 shrink-0">{i + 1}</span>
                      <span className="text-[12.5px] text-ink-200 truncate flex-1">
                        {q.text || <span className="text-ink-500">(attachments only)</span>}
                      </span>
                      {q.files.length > 0 && (
                        <span className="text-[11px] text-ink-500 shrink-0">
                          {q.files.length} {q.files.length === 1 ? "file" : "files"}
                        </span>
                      )}
                      <button
                        onClick={() => removeQueued(q.id)}
                        className="shrink-0 w-5 h-5 rounded text-ink-500 hover:text-ink-100 hover:bg-ink-850 flex items-center justify-center transition"
                        title="Remove from queue"
                        aria-label="Remove from queue"
                      >
                        <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                          <path d="M3 3l10 10M13 3L3 13" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {replies.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {replies.map((r) => (
                    <ReplyChip
                      key={r.id}
                      reply={r}
                      onOpen={() => openReply(r)}
                      onRemove={() => setReplies((list) => list.filter((x) => x.id !== r.id))}
                    />
                  ))}
                </div>
              )}
              {pending.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-2">
                  {pending.map((p) => (
                    <PendingChip key={p.id} pending={p} onRemove={() => removePending(p.id)} />
                  ))}
                </div>
              )}
              {dragOver && pending.length === 0 && (
                <div className="mb-2 text-center text-[12px] text-accent-300 font-mono py-3 rounded-lg border-2 border-dashed border-accent-500/40 bg-accent-500/5">
                  Drop files to attach (PNG / JPG / WebP / GIF / PDF / TXT, max 5 MB each)
                </div>
              )}
              <div className="relative flex items-end gap-2 bg-ink-900 border border-ink-800 rounded-2xl px-3.5 py-2.5 focus-within:border-accent-500/50 focus-within:ring-4 focus-within:ring-accent-500/10 shadow-elev-3 transition-all duration-200">
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(e) => {
                    setInput(e.target.value);
                    if (historyIndex !== -1) {
                      // user is typing → "commit" the recalled msg as new draft
                      setHistoryIndex(-1);
                      draftRef.current = e.target.value;
                    }
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={touch ? "Type a message…" : "Type a message…  (↑↓ to recall, ⇧↵ for newline)"}
                  className="flex-1 bg-transparent text-[14px] text-ink-100 resize-none focus:outline-none placeholder:text-ink-500 py-1.5 max-h-48 leading-relaxed"
                  rows={2}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,.heic,.heif,application/pdf,text/plain,text/markdown,.md,.markdown,.txt"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="shrink-0 w-9 h-9 rounded-xl text-ink-400 hover:text-ink-100 hover:bg-ink-850 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition"
                  title="Attach file"
                  aria-label="Attach file"
                >
                  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M11.5 6.5L6 12a3 3 0 0 1-4-4l5-5a2 2 0 0 1 3 3l-5 5a1 1 0 0 1-1.5-1.5L8 5.5" />
                  </svg>
                </button>
                {busy && (
                  <button
                    onClick={stopGeneration}
                    className="shrink-0 w-9 h-9 rounded-xl bg-rose-500 hover:bg-rose-400 text-white transition-all flex items-center justify-center shadow-md shadow-rose-500/30"
                    aria-label="Stop generation"
                    title={queue.length > 0 ? "Stop generation (queued messages go back to the input)" : "Stop generation"}
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                      <rect x="3" y="3" width="10" height="10" rx="1.5" />
                    </svg>
                  </button>
                )}
                {(!busy || input.trim() || pending.length > 0 || replies.length > 0) && (
                  <button
                    onClick={() => send()}
                    disabled={(!input.trim() && pending.length === 0 && replies.length === 0) || (busy && queue.length >= MAX_QUEUE)}
                    className="shrink-0 w-9 h-9 rounded-xl bg-gradient-to-br from-accent-400 to-accent-600 hover:from-accent-300 hover:to-accent-500 text-white transition-all disabled:from-ink-800 disabled:to-ink-800 disabled:text-ink-600 disabled:cursor-not-allowed disabled:shadow-none flex items-center justify-center shadow-accent-glow"
                    aria-label={busy ? "Queue message" : "Send"}
                    title={busy ? (queue.length >= MAX_QUEUE ? `Queue is full (${MAX_QUEUE})` : "Queue message — sent after the reply") : undefined}
                  >
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M8 13V3M3 8l5-5 5 5" />
                    </svg>
                  </button>
                )}
              </div>
              <div className="mt-1.5 text-[10px] text-ink-500 text-right font-mono">
                {tokenCount.toLocaleString()} tok · {messages.length} msgs
              </div>
            </div>
          </div>
        </main>
        )}

        {!homeOpen && !mailOpen && !tasksOpen && !archiveOpen && memoryOpen && memoryHostExpert && (
          <MemoryPanel
            expertId={memoryHostExpert.id}
            expertName={memoryHostExpert.name}
            refreshKey={memoryRefreshKey}
            onClose={() => setMemoryOpen(false)}
          />
        )}

        <SearchPalette
          isOpen={searchOpen}
          onClose={() => setSearchOpen(false)}
          onPick={jumpToChat}
          experts={experts}
        />

        {editExpertOpen && activeExpert && (
          <EditExpertDialog
            expertId={activeExpert.id}
            takenColors={experts.reduce<Partial<Record<ExpertColor, string[]>>>((acc, e) => {
              if (e.id === activeExpert.id) return acc;
              const c = expertColor(e.id, e.color);
              (acc[c] ??= []).push(e.name);
              return acc;
            }, {})}
            onClose={() => setEditExpertOpen(false)}
            onSaved={handleExpertSaved}
          />
        )}

        <NewExpertDialog
          isOpen={newExpertOpen}
          onClose={() => setNewExpertOpen(false)}
          onCreated={handleExpertCreated}
        />

        {toast && (
          <div
            role="status"
            className={`fixed bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-[92vw] text-[12.5px] font-medium px-4 py-2 rounded-lg shadow-elev-3 animate-fade-up backdrop-blur-sm ${
              toast.kind === "success"
                ? "flex items-center gap-2 bg-ink-900/95 border border-emerald-500/40 text-ink-100"
                : "bg-rose-500/90 text-white"
            }`}
          >
            {toast.kind === "success" && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-emerald-400 shrink-0">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            )}
            {toast.msg}
          </div>
        )}
      </div>
    </ExpertColorsProvider>
  );
}

function PendingChip({ pending, onRemove }: { pending: PendingFile; onRemove: () => void }) {
  const isImage = pending.previewUrl != null;
  const ext = pending.file.name.split(".").pop()?.toUpperCase() ?? "?";
  return (
    <div className="relative group flex items-center gap-2 bg-ink-925 border border-ink-800 rounded-lg pl-1 pr-2 py-1 max-w-[200px]">
      {isImage ? (
        <img
          src={pending.previewUrl!}
          alt={pending.file.name}
          className="w-9 h-9 rounded object-cover bg-ink-900 shrink-0"
        />
      ) : (
        <div className="w-9 h-9 rounded bg-ink-900 border border-ink-800 flex items-center justify-center text-[10px] font-mono text-ink-400 shrink-0">
          {ext}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[11.5px] text-ink-100 truncate">{pending.file.name}</div>
        <div className="text-[10px] text-ink-500 font-mono">
          {(pending.file.size / 1024).toFixed(0)} KB
        </div>
      </div>
      <button
        onClick={onRemove}
        className="shrink-0 text-ink-500 hover:text-rose-400 hover:bg-ink-850 rounded p-0.5 transition"
        aria-label="Remove"
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}
