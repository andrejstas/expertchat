"use client";

import type { ChatMeta } from "./ChatPanel";
import { formatRelative } from "./ExpertSidebar";

export function ArchiveIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2" y="3" width="12" height="3" rx="1" />
      <path d="M3 6v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6M6.5 9h3" />
    </svg>
  );
}

// One expert's archived chats, opened from the archive button next to "+" in the sidebar.
export default function ArchiveView({
  expertName,
  chats,
  onOpen,
  onRestore,
  onClose,
  menu,
}: {
  expertName: string;
  chats: ChatMeta[];
  onOpen: (chatId: string) => void;
  onRestore: (chatId: string) => void;
  onClose: () => void;
  menu?: React.ReactNode;
}) {
  const archived = chats
    .filter((c) => c.archivedAt)
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));

  return (
    <main className="flex-1 flex flex-col min-w-0 chat-surface">
      <header className="border-b border-blend px-3 md:px-6 h-14 md:h-16 flex items-center gap-2.5 md:gap-3">
        {menu}
        <div className="shrink-0 w-8 h-8 md:w-9 md:h-9 rounded-lg bg-accent-500/15 text-accent-300 ring-1 ring-accent-500/30 flex items-center justify-center">
          <ArchiveIcon size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-ink-100 leading-tight">Archived conversations</div>
          <div className="text-[11.5px] text-ink-500 truncate">{expertName} · {archived.length}</div>
        </div>
        <button
          onClick={onClose}
          className="text-ink-400 hover:text-ink-100 hover:bg-ink-900 rounded-md p-1.5 transition"
          title="Back to the chat"
          aria-label="Close archive"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-3 md:px-6 py-4 md:py-5">
        <div className="max-w-3xl mx-auto">
          {archived.length === 0 ? (
            <div className="text-[13px] text-ink-500 leading-relaxed">
              No archived conversations. Archive a chat with the button in its header; it leaves the sidebar list
              but stays here, and writing to it brings it back.
            </div>
          ) : (
            <div className="rounded-xl border border-ink-800 bg-ink-925 overflow-hidden">
              {archived.map((c) => (
                <div key={c.id} className="flex items-center gap-2 border-b border-ink-850 last:border-b-0 hover:bg-ink-900 transition">
                  <button onClick={() => onOpen(c.id)} className="min-w-0 flex-1 px-4 py-3 text-left">
                    <div className="text-[13.5px] font-medium text-ink-200 truncate">{c.title}</div>
                    <div className="text-[11.5px] text-ink-500 mt-0.5">
                      {c.msgCount} msg{c.msgCount === 1 ? "" : "s"} · archived {formatRelative(c.archivedAt!)}
                    </div>
                  </button>
                  <button
                    onClick={() => onRestore(c.id)}
                    className="shrink-0 mr-3 text-[12px] text-ink-400 hover:text-ink-100 hover:bg-ink-850 px-2.5 py-1 rounded-md transition"
                    title="Back to the sidebar list"
                  >
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
