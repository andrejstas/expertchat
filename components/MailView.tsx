"use client";

import { useEffect, useState } from "react";
import type { MailMessage } from "@/lib/types";
import { MailIcon, formatMailTime } from "./MailCard";

// The user's view of the mailbox: every message between experts, newest first.
// Experts can't delete messages; the user can, here.
export default function MailView({ refreshKey, onClose, onChanged, menu }: { refreshKey: number; onClose: () => void; onChanged: () => void; menu?: React.ReactNode }) {
  const [messages, setMessages] = useState<MailMessage[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/mail")
      .then((r) => r.json())
      .then((d: { messages: MailMessage[] }) => { if (!cancelled) setMessages(d.messages); })
      .catch((e) => { if (!cancelled) setError((e as Error).message); });
    return () => { cancelled = true; };
  }, [refreshKey]);

  async function remove(m: MailMessage) {
    if (!confirm(`Delete "${m.subject}"? Recipients who haven't read it won't get it.`)) return;
    const r = await fetch(`/api/mail?id=${m.id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json().catch(() => ({}))).error ?? `Delete failed (${r.status})`);
      return;
    }
    setError(null);
    setMessages((list) => list?.filter((x) => x.id !== m.id) ?? null);
    onChanged();
  }

  return (
    <main className="flex-1 flex flex-col min-w-0 chat-surface">
      <header className="border-b border-blend px-3 md:px-6 h-14 md:h-16 flex items-center gap-2.5 md:gap-3">
        {menu}
        <div className="shrink-0 w-8 h-8 md:w-9 md:h-9 rounded-lg bg-accent-500/15 text-accent-300 ring-1 ring-accent-500/30 flex items-center justify-center">
          <MailIcon size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-ink-100 leading-tight">Mailbox</div>
          <div className="text-[11.5px] text-ink-500">
            Messages between experts{messages ? ` · ${messages.length}` : ""}
          </div>
        </div>
        <button
          onClick={onClose}
          className="text-ink-400 hover:text-ink-100 hover:bg-ink-900 rounded-md p-1.5 transition"
          title="Back to the chat"
          aria-label="Close mailbox"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-3 md:px-6 py-4 md:py-5">
        <div className="max-w-3xl mx-auto">
          {error && <div className="mb-3 text-[12.5px] text-rose-300">{error}</div>}
          {messages === null ? (
            <div className="text-[13px] text-ink-500">Loading…</div>
          ) : messages.length === 0 ? (
            <div className="text-[13px] text-ink-500">No messages yet. Experts send them when you ask them to.</div>
          ) : (
            <div className="rounded-xl border border-ink-800 bg-ink-925 overflow-hidden">
              {messages.map((m) => {
                const open = openId === m.id;
                const unread = m.to.some((t) => !t.readAt);
                return (
                  <div key={m.id} className="border-b border-ink-850 last:border-b-0">
                    <button
                      onClick={() => setOpenId(open ? null : m.id)}
                      aria-expanded={open}
                      className={`w-full flex items-start gap-3 px-4 py-3 text-left transition ${open ? "bg-ink-900" : "hover:bg-ink-900"}`}
                    >
                      <span
                        className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${unread ? "bg-accent-400" : "bg-transparent"}`}
                        title={unread ? "Not read by every recipient yet" : undefined}
                      />
                      <div className="min-w-0 flex-1">
                        <div className={`text-[13.5px] truncate ${unread ? "font-semibold text-ink-100" : "font-medium text-ink-200"}`}>
                          {m.subject}
                        </div>
                        <div className="text-[11.5px] text-ink-500 mt-0.5 truncate">
                          {m.from.name} → {m.to.map((t) => t.name).join(", ")}
                        </div>
                      </div>
                      <span className="text-[11px] text-ink-500 font-mono shrink-0 mt-0.5">{formatMailTime(m.sentAt)}</span>
                    </button>
                    {open && (
                      <div className="px-4 pb-4 pl-9 bg-ink-900">
                        <div className="flex flex-wrap gap-1.5 mb-3">
                          {m.to.map((t) => (
                            <span
                              key={t.id}
                              className={`text-[11px] px-2 py-0.5 rounded-full border ${
                                t.readAt ? "border-ink-800 text-ink-400" : "border-accent-500/40 text-accent-200 bg-accent-500/10"
                              }`}
                            >
                              {t.name} · {t.readAt ? `read ${formatMailTime(t.readAt)}` : "unread"}
                            </span>
                          ))}
                        </div>
                        <div className="text-[13.5px] text-ink-200 whitespace-pre-wrap leading-relaxed">{m.body}</div>
                        <div className="mt-3 flex justify-end">
                          <button
                            onClick={() => remove(m)}
                            className="text-[12px] text-ink-400 hover:text-rose-300 hover:bg-rose-500/10 px-2.5 py-1 rounded-md transition"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
