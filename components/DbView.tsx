"use client";

import { useEffect, useRef, useState } from "react";

interface Column {
  name: string;
  type: "text" | "integer" | "real";
  required: boolean;
  auto: boolean;
}

interface Table {
  name: string;
  description: string;
  rows: number;
  columns: Column[];
}

type Row = Record<string, string | number | null>;

interface Page {
  table: Table;
  rows: Row[];
  total: number;
  offset: number;
  limit: number;
}

const INPUT_STYLE = { backgroundColor: "#181228", color: "#faf6ff", caretColor: "#faf6ff" };
const INPUT_CLASS =
  "w-full border border-ink-800 focus:border-accent-500/50 focus:ring-2 focus:ring-accent-500/15 rounded-lg px-2.5 py-1.5 text-[12.5px] focus:outline-none";

const show = (v: Row[string] | undefined) => (v === null || v === undefined ? "" : String(v));

function BackButton({ onClick, label = "Back" }: { onClick: () => void; label?: string }) {
  return (
    <button
      onClick={onClick}
      className="text-[11.5px] text-ink-400 hover:text-ink-200 inline-flex items-center gap-1 px-1 py-0.5 rounded transition"
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 4l-4 4 4 4" />
      </svg>
      {label}
    </button>
  );
}

function Pager({ page, onGo }: { page: Page; onGo: (offset: number) => void }) {
  const to = page.offset + page.rows.length;
  const btn =
    "px-1.5 py-0.5 rounded hover:bg-ink-900 hover:text-ink-200 disabled:opacity-30 disabled:hover:bg-transparent transition";
  return (
    <div className="flex items-center gap-1 text-[10.5px] font-mono text-ink-400 shrink-0">
      <span className="mr-1">
        {page.offset + 1}–{to} of {page.total}
      </span>
      <button onClick={() => onGo(Math.max(0, page.offset - page.limit))} disabled={page.offset === 0} className={btn} aria-label="Previous page">
        ‹
      </button>
      <button onClick={() => onGo(page.offset + page.limit)} disabled={to >= page.total} className={btn} aria-label="Next page">
        ›
      </button>
    </div>
  );
}

// Remounted per expert (key in MemoryPanel), so no state leaks between experts.
export default function DbView({ expertId, refreshKey }: { expertId: string; refreshKey: number }) {
  const [tables, setTables] = useState<Table[] | null>(null);
  const [openName, setOpenName] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Row | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/db/tables?expertId=${encodeURIComponent(expertId)}`)
      .then((r) => r.json())
      .then((j: { tables?: Table[] }) => !cancelled && setTables(j.tables ?? []))
      .catch(() => !cancelled && setTables([]));
    return () => {
      cancelled = true;
    };
  }, [expertId, refreshKey]);

  useEffect(() => {
    if (!openName) return;
    let cancelled = false;
    fetch(`/api/db/rows?expertId=${encodeURIComponent(expertId)}&table=${encodeURIComponent(openName)}&offset=${offset}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || `${r.status}`);
        return j as Page;
      })
      .then((p) => {
        if (cancelled) return;
        setPage(p);
        setPageError(null);
      })
      .catch((e) => !cancelled && setPageError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, [expertId, openName, offset, refreshKey]);

  function openTable(name: string) {
    setPage(null);
    setPageError(null);
    setOffset(0);
    setOpenName(name);
  }

  function startEdit(row: Row) {
    setEditing(row);
    setDraft(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, show(v)])));
    setSaveError(null);
  }

  function setField(name: string, value: string) {
    setDraft((d) => ({ ...d, [name]: value }));
    setSaveError(null);
  }

  const editable = page?.table.columns.filter((c) => !c.auto) ?? [];
  const changed = editing ? editable.filter((c) => draft[c.name] !== show(editing[c.name])) : [];

  async function save() {
    if (!editing || !openName || changed.length === 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      const values = Object.fromEntries(changed.map((c) => [c.name, draft[c.name] === "" ? null : draft[c.name]]));
      const r = await fetch(`/api/db/rows?expertId=${encodeURIComponent(expertId)}&table=${encodeURIComponent(openName)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editing.id, values }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `${r.status}`);
      setPage((p) => p && { ...p, rows: p.rows.map((row) => (row.id === j.row.id ? j.row : row)) });
      setEditing(null);
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (editing && page) {
    const meta = page.table.columns.filter((c) => c.auto && c.name !== "id");
    return (
      <div
        className="p-4 animate-fade-up"
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); setEditing(null); }
          if (e.key === "s" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
        }}
      >
        <div className="mb-3">
          <BackButton onClick={() => setEditing(null)} label={page.table.name} />
        </div>
        <div className="text-[11.5px] font-mono text-ink-400 mb-3">
          {page.table.name} · id {show(editing.id)}
        </div>
        <div className="space-y-3">
          {editable.map((c, i) => (
            <label key={c.name} className="block">
              <div className="text-[10.5px] font-mono text-ink-400 mb-1">
                {c.name}
                <span className="text-ink-500"> · {c.type}{c.required ? " · required" : ""}</span>
              </div>
              {c.type === "text" ? (
                <textarea
                  value={draft[c.name] ?? ""}
                  onChange={(e) => setField(c.name, e.target.value)}
                  autoFocus={i === 0}
                  rows={Math.max(1, Math.min(8, Math.ceil((draft[c.name] ?? "").length / 40)))}
                  style={INPUT_STYLE}
                  className={`${INPUT_CLASS} resize-none`}
                />
              ) : (
                <input
                  value={draft[c.name] ?? ""}
                  onChange={(e) => setField(c.name, e.target.value)}
                  autoFocus={i === 0}
                  inputMode={c.type === "integer" ? "numeric" : "decimal"}
                  style={INPUT_STYLE}
                  className={`${INPUT_CLASS} font-mono`}
                />
              )}
            </label>
          ))}
        </div>
        {meta.length > 0 && (
          <div className="mt-3 text-[10.5px] font-mono text-ink-500 space-y-0.5">
            {meta.map((c) => (
              <div key={c.name}>
                {c.name}: {show(editing[c.name])}
              </div>
            ))}
          </div>
        )}
        {page.table.description && (
          <div className="mt-3 text-[11px] text-ink-400 leading-snug">{page.table.description}</div>
        )}
        {saveError && <div className="mt-3 text-[12px] text-rose-300">{saveError}</div>}
        <div className="flex items-center justify-end gap-2 mt-3">
          <span className="mr-auto text-[10.5px] text-ink-500 font-mono">
            <kbd className="text-ink-300">⌘S</kbd> save · <kbd className="text-ink-300">esc</kbd> cancel
          </span>
          <button
            onClick={() => setEditing(null)}
            disabled={saving}
            className="text-[12px] text-ink-300 hover:text-ink-100 px-2.5 py-1 rounded hover:bg-ink-900 transition"
          >
            Cancel
          </button>
          <button
            onClick={save}
            disabled={saving || changed.length === 0}
            className="text-[12px] bg-gradient-to-br from-accent-400 to-accent-600 hover:from-accent-300 hover:to-accent-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium px-3 py-1 rounded transition shadow-sm"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    );
  }

  if (openName) {
    const visible = page?.table.columns.filter((c) => c.name === "id" || !c.auto) ?? [];
    const go = (next: number) => {
      setOffset(next);
      topRef.current?.scrollIntoView({ block: "start" });
    };
    return (
      <div ref={topRef} className="p-4 animate-fade-up">
        <div className="mb-3">
          <BackButton onClick={() => setOpenName(null)} />
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11.5px] font-mono text-ink-400 truncate">{openName}</div>
          {page && page.total > page.limit && <Pager page={page} onGo={go} />}
        </div>
        {page?.table.description && (
          <div className="text-[11px] text-ink-500 leading-snug mt-1">{page.table.description}</div>
        )}
        {pageError ? (
          <div className="mt-3 text-[12px] text-rose-300">{pageError}</div>
        ) : !page ? (
          <div className="mt-3 text-sm text-ink-400">Loading…</div>
        ) : page.total === 0 ? (
          <div className="mt-3 text-[13px] text-ink-400">No rows yet.</div>
        ) : (
          <>
            <div className="mt-3 overflow-x-auto rounded-lg border border-ink-850">
              <table className="w-full text-[11.5px]">
                <thead>
                  <tr className="text-left text-ink-400 bg-ink-900">
                    {visible.map((c) => (
                      <th key={c.name} className="px-2 py-1.5 font-mono font-medium whitespace-nowrap">{c.name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((row) => (
                    <tr
                      key={show(row.id)}
                      onClick={() => startEdit(row)}
                      className="border-t border-ink-900 hover:bg-ink-900 cursor-pointer text-ink-200"
                      title="Click to edit"
                    >
                      {visible.map((c) => (
                        <td
                          key={c.name}
                          className={`px-2 py-1.5 truncate ${c.type === "text" ? "max-w-[160px]" : "font-mono text-right"}`}
                          title={show(row[c.name])}
                        >
                          {row[c.name] === null ? <span className="text-ink-600">–</span> : show(row[c.name])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end mt-2">
              <Pager page={page} onGo={go} />
            </div>
          </>
        )}
      </div>
    );
  }

  if (!tables) return <div className="p-5 text-sm text-ink-400">Loading…</div>;
  if (tables.length === 0) return <div className="p-5 text-[13px] text-ink-400">This expert has no tables.</div>;

  return (
    <div className="px-3 py-3 space-y-0.5">
      {tables.map((t) => (
        <button
          key={t.name}
          onClick={() => openTable(t.name)}
          className="block w-full text-left px-2.5 py-2 rounded-lg hover:bg-ink-900 hover:shadow-elev-1 border border-transparent hover:border-ink-800 transition-all duration-200"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[12.5px] text-ink-100 font-medium truncate">{t.name}</span>
            <span className="text-[9.5px] text-ink-500 font-mono shrink-0">
              {t.rows} {t.rows === 1 ? "row" : "rows"}
            </span>
          </div>
          {t.description && <div className="text-[11px] text-ink-400 line-clamp-2 max-h-[3em] mt-0.5">{t.description}</div>}
        </button>
      ))}
    </div>
  );
}
