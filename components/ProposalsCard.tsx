"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ChangesList from "./ChangesList";
import type { ProposalView } from "@/lib/proposals";

// What an expert's tools proposed in this reply, shown under it as the server stored it, with
// one decision for all of it. Approve sends back the fingerprints shown here, so the server
// carries out exactly this and refuses anything that changed since.
export default function ProposalsCard({ ids, onDecided }: { ids: string[]; onDecided?: () => void }) {
  const [views, setViews] = useState<ProposalView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // While the reply streams, ids grow; an older, slower load mustn't overwrite a newer one.
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const r = await fetch(`/api/proposals?ids=${encodeURIComponent(ids.join(","))}`);
      const { proposals } = (await r.json()) as { proposals: ProposalView[] };
      if (seq === loadSeq.current) setViews(proposals);
    } catch {
      if (seq === loadSeq.current) setError("Couldn't load the proposals.");
    }
  }, [ids]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(action: "approve" | "reject") {
    if (!views) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, items: views.filter((v) => v.status === "pending").map((v) => ({ id: v.id, fingerprint: v.fingerprint })) }),
      });
      if (!r.ok) setError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't save the decision.");
      await load();
      if (r.ok) onDecided?.();
    } finally {
      setBusy(false);
    }
  }

  if (!views) {
    return error ? <div className="mt-2 text-[12px] text-rose-300">{error}</div> : null;
  }
  if (views.length === 0) return null;

  const pending = views.filter((v) => v.status === "pending");
  const blocked = pending.filter((v) => v.outdated || v.unsupported);
  const files = views.flatMap((v) => (v.change ? [v.change] : []));
  const others = views.filter((v) => !v.change);
  const decidedAs = pending.length ? null : views.every((v) => v.status === "applied") ? "applied" : "rejected";

  return (
    <div className={`mt-2 rounded-xl border bg-ink-925 overflow-hidden ${pending.length ? "border-accent-500/50" : "border-ink-800"}`}>
      <div className="px-3 py-1.5 text-[10.5px] uppercase tracking-wider text-ink-400 font-semibold border-b border-ink-850">
        Proposed changes · {views.length}
      </div>
      <ChangesList changes={files} bare open={pending.length > 0} />
      {others.map((v) => (
        <div key={v.id} className="px-3 py-1.5 border-b border-ink-850 last:border-b-0">
          <div className="text-[12px] text-ink-200">{v.title}</div>
          {v.details?.map((d) => (
            <div key={d.label} className="text-[11.5px] text-ink-400 mt-0.5 break-words">
              <span className="text-ink-500">{d.label}:</span> {d.value}
            </div>
          ))}
        </div>
      ))}
      <div className="flex items-center gap-2 px-3 py-2 border-t border-ink-850 bg-ink-950/40">
        {decidedAs ? (
          <span className={`text-[12px] ${decidedAs === "applied" ? "text-emerald-300" : "text-ink-400"}`}>
            {decidedAs === "applied" ? "✓ Approved and written" : "Rejected"}
          </span>
        ) : (
          <>
            <span className="text-[12px] text-ink-400 flex-1 min-w-0">
              {blocked.some((v) => v.unsupported)
                ? "The app can't carry out one of these."
                : blocked.length
                  ? "A file changed since this was proposed. Reject it and ask again."
                  : "Nothing is written until you approve."}
            </span>
            <button
              onClick={() => void decide("reject")}
              disabled={busy}
              className="shrink-0 text-[12px] text-ink-300 hover:text-ink-100 hover:bg-ink-850 px-2.5 py-1 rounded-md transition disabled:opacity-50"
            >
              Reject
            </button>
            <button
              onClick={() => void decide("approve")}
              disabled={busy || blocked.length > 0}
              className="shrink-0 text-[12px] font-medium text-white bg-accent-600 hover:bg-accent-500 px-3 py-1 rounded-md transition disabled:opacity-40 disabled:hover:bg-accent-600"
            >
              Approve
            </button>
          </>
        )}
      </div>
      {error && <div className="px-3 pb-2 text-[12px] text-rose-300">{error}</div>}
    </div>
  );
}
