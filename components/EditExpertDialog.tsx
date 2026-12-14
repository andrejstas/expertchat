"use client";

import { useEffect, useState } from "react";
import { PALETTE, colorClasses, type ExpertColor } from "@/lib/expertColor";

const fieldClass =
  "w-full bg-ink-900 border border-ink-800 focus:border-accent-500/50 focus:ring-2 focus:ring-accent-500/15 rounded-lg px-3 py-2 text-[13px] text-ink-100 placeholder:text-ink-500 focus:outline-none";
const labelClass = "block text-[11px] uppercase tracking-[0.1em] text-ink-500 font-semibold mb-1.5";
const primaryClass =
  "text-[12px] bg-gradient-to-br from-accent-400 to-accent-600 hover:from-accent-300 hover:to-accent-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium px-3 py-1.5 rounded transition shadow-sm";

interface Form {
  name: string;
  description: string;
  color: string | null;
  tools: string[];
  systemPrompt: string;
}

interface Loaded extends Form {
  hash: string;
  toolChoices: { optional: string[]; alwaysOn: string[] };
}

export default function EditExpertDialog({
  expertId,
  takenColors,
  onClose,
  onSaved,
}: {
  expertId: string;
  /** Colours other experts use, with their names. */
  takenColors: Partial<Record<ExpertColor, string[]>>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/experts/edit?id=${encodeURIComponent(expertId)}`)
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error ?? "could not load the expert");
        if (cancelled) return;
        setLoaded(data);
        setForm({
          name: data.name, description: data.description, color: data.color,
          tools: data.tools, systemPrompt: data.systemPrompt,
        });
      })
      .catch((e) => !cancelled && setError((e as Error).message));
    return () => { cancelled = true; };
  }, [expertId]);

  const dirty = !!(loaded && form) && JSON.stringify(form) !== JSON.stringify({
    name: loaded.name, description: loaded.description, color: loaded.color,
    tools: loaded.tools, systemPrompt: loaded.systemPrompt,
  });

  function requestClose() {
    if (saving) return;
    if (dirty && !window.confirm("Discard your changes?")) return;
    onClose();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") requestClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function save() {
    if (!form || !loaded) return;
    setSaving(true);
    setError(null);
    try {
      const r = await fetch("/api/experts/edit", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: expertId, hash: loaded.hash, ...form }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error ?? "save failed");
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
  const toolNames = loaded ? [...new Set([...loaded.toolChoices.optional, ...loaded.tools])] : [];
  const canSave = !!form && dirty && form.name.trim() && form.description.trim() && form.systemPrompt.trim() && !saving;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[6vh] bg-black/40 backdrop-blur-sm animate-fade-up"
      onClick={requestClose}
    >
      <div
        className="w-[760px] max-w-[94vw] max-h-[88vh] flex flex-col bg-ink-925 border border-ink-800 rounded-2xl shadow-elev-4 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-ink-850 flex items-baseline gap-2">
          <span className="text-[15px] font-medium text-ink-100">Edit expert</span>
          <span className="text-[12px] font-mono text-ink-500">{expertId}</span>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {!form ? (
            !error && <div className="text-[12.5px] text-ink-500">Loading…</div>
          ) : (
            <>
              <div>
                <label className={labelClass}>Name</label>
                <input value={form.name} onChange={(e) => set("name", e.target.value)} className={fieldClass} />
              </div>
              <div>
                <label className={labelClass}>Description</label>
                <textarea
                  value={form.description}
                  onChange={(e) => set("description", e.target.value)}
                  className={`${fieldClass} resize-none leading-relaxed`}
                  rows={2}
                />
              </div>

              <div>
                <label className={labelClass}>Color</label>
                <div className="grid grid-cols-10 max-md:grid-cols-5 gap-2 w-max">
                  {PALETTE.map((c) => {
                    const takenBy = takenColors[c];
                    const selected = form.color === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => set("color", c)}
                        title={takenBy ? `${c} · used by ${takenBy.join(", ")}` : c}
                        aria-label={c}
                        aria-pressed={selected}
                        className={`relative w-8 h-8 rounded-md ${colorClasses(c).avatar} transition ${
                          selected ? "ring-2 ring-offset-2 ring-offset-ink-925 ring-ink-100" : "hover:scale-110"
                        }`}
                      >
                        {takenBy && (
                          <span className="absolute inset-0 m-auto w-2 h-2 rounded-full bg-ink-950/55" />
                        )}
                      </button>
                    );
                  })}
                </div>
                <div className="mt-1.5 text-[11.5px] text-ink-500">
                  <span className="text-ink-300">{form.color ?? "derived from the id"}</span>
                  {form.color && takenColors[form.color as ExpertColor] && ` · also used by ${takenColors[form.color as ExpertColor]!.join(", ")}`}
                  {" · "}a dot marks a colour another expert uses
                </div>
              </div>

              <div>
                <label className={labelClass}>Tools</label>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {loaded!.toolChoices.alwaysOn.map((t) => (
                    <label key={t} className="flex items-center gap-2 text-[13px] text-ink-500 select-none" title="Every expert has it">
                      <input type="checkbox" checked disabled />
                      <span className="font-mono">{t}</span>
                    </label>
                  ))}
                  {toolNames.map((t) => (
                    <label key={t} className="flex items-center gap-2 text-[13px] text-ink-200 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={form.tools.includes(t)}
                        onChange={(e) => set("tools", e.target.checked ? [...form.tools, t] : form.tools.filter((x) => x !== t))}
                      />
                      <span className="font-mono">{t}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <label className={labelClass}>Instructions</label>
                <textarea
                  value={form.systemPrompt}
                  onChange={(e) => set("systemPrompt", e.target.value)}
                  className={`${fieldClass} font-mono text-[12.5px] resize-y leading-relaxed`}
                  rows={18}
                  spellCheck={false}
                />
              </div>
            </>
          )}

          {error && <div className="text-[12.5px] text-rose-300 whitespace-pre-wrap">{error}</div>}
        </div>

        <div className="border-t border-ink-850 px-5 py-3 flex items-center justify-end gap-2">
          <button
            onClick={requestClose}
            disabled={saving}
            className="text-[12px] text-ink-300 hover:text-ink-100 px-2.5 py-1.5 rounded hover:bg-ink-900 transition"
          >
            Cancel
          </button>
          <button onClick={save} disabled={!canSave} className={primaryClass}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
