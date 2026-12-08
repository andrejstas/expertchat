"use client";

import { useState } from "react";
import type { MailMessage } from "@/lib/types";

export function MailIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2" y="3.5" width="12" height="9" rx="1.5" />
      <path d="M2.5 4.5 8 9l5.5-4.5" />
    </svg>
  );
}

// Mailbox messages the expert got with the user's message, shown above its reply.
export default function MailCard({ mail }: { mail: MailMessage[] }) {
  const [open, setOpen] = useState(false);
  const senders = [...new Set(mail.map((m) => m.from.name))].join(", ");

  return (
    <div className="mb-2 rounded-xl border border-accent-500/30 bg-accent-500/[0.06] overflow-hidden">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-accent-500/10 transition"
      >
        <span className="text-accent-300"><MailIcon size={12} /></span>
        <span className="text-[12px] font-medium text-accent-200">
          {mail.length} {mail.length === 1 ? "message" : "messages"} from {senders}
        </span>
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          className={`ml-auto text-ink-500 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden>
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div className="border-t border-accent-500/20">
          {mail.map((m) => (
            <div key={m.id} className="px-3 py-2.5 border-b border-ink-850 last:border-b-0">
              <div className="text-[12.5px] font-semibold text-ink-100">{m.subject}</div>
              <div className="text-[11px] text-ink-500 mt-0.5">
                {m.from.name} → {m.to.map((t) => t.name).join(", ")} · {formatMailTime(m.sentAt)}
              </div>
              <div className="text-[13px] text-ink-200 mt-2 whitespace-pre-wrap leading-relaxed">{m.body}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function formatMailTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}
