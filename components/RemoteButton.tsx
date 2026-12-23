"use client";

import { useEffect, useState } from "react";

interface RemoteSession {
  url: string;
  startedAt: string;
}

// "Continue in the Claude app": starts this chat in Claude Code with Remote Control on the
// server (lib/remoteSessions.ts) and offers its link. The link is a real <a> the user taps: a
// window opened after an await is blocked as a popup on the phone.
export default function RemoteButton({ expertId, chatId }: { expertId: string; chatId: string | null }) {
  const [session, setSession] = useState<RemoteSession | null>(null);
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const query = `expertId=${encodeURIComponent(expertId)}${chatId ? `&chatId=${encodeURIComponent(chatId)}` : ""}`;

  useEffect(() => {
    let cancelled = false;
    setSession(null);
    setOpen(false);
    setMessage(null);
    fetch(`/api/remote?${query}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && d) setSession(d.session); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [query]);

  const start = async () => {
    setOpen(true);
    if (session) return;
    setStarting(true);
    setMessage(null);
    try {
      const r = await fetch(`/api/remote?${query}`, { method: "POST" });
      const d = await r.json();
      if (!r.ok) setMessage(d.error ?? "Could not start it.");
      else {
        setSession(d.session);
        setMessage(d.note);
      }
    } catch {
      setMessage("Could not start it.");
    } finally {
      setStarting(false);
    }
  };

  const stop = async () => {
    await fetch(`/api/remote?${query}`, { method: "DELETE" }).catch(() => {});
    setSession(null);
    setMessage(null);
    setOpen(false);
  };

  return (
    <div className="relative">
      <button
        onClick={() => (open ? setOpen(false) : void start())}
        className={`relative p-1.5 rounded-md transition ${
          session ? "bg-accent-500/15 text-accent-300" : "text-ink-400 hover:text-ink-100 hover:bg-ink-900"
        }`}
        title={session ? "Running in the Claude app" : "Continue in the Claude app"}
        aria-label="Continue in the Claude app"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="6" y="2" width="12" height="20" rx="2.5" />
          <path d="M11 18h2" />
        </svg>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full mt-1 z-20 bg-ink-900 border border-ink-800 rounded-lg shadow-elev-3 p-3 w-[260px] text-[12.5px] text-ink-300 space-y-2.5">
            {starting && <div>Starting Claude Code…</div>}
            {session && (
              <>
                <div>
                  {chatId ? "This chat goes on" : "A new conversation with this expert runs"} in Claude Code on this computer, with the same limits as here. It stops after 4 hours without activity.
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={session.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setOpen(false)}
                    className="flex-1 text-center px-3 py-1.5 rounded-md bg-accent-500 text-white font-medium hover:bg-accent-400 transition"
                  >
                    Open in the Claude app
                  </a>
                  <button
                    onClick={() => void stop()}
                    className="px-3 py-1.5 rounded-md border border-ink-800 text-ink-300 hover:text-ink-100 hover:border-ink-700 transition"
                  >
                    Stop
                  </button>
                </div>
              </>
            )}
            {message && <div className={session ? "text-ink-500" : "text-rose-300"}>{message}</div>}
          </div>
        </>
      )}
    </div>
  );
}
