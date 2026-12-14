"use client";

import { useEffect, useRef, useState } from "react";
import type { Task } from "@/lib/types";
import type { TaskPriority, TaskStatus } from "@/mcp/tasks/schema";

export function TasksIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
      <path d="M5.5 8.2l1.8 1.8 3.4-3.6" />
    </svg>
  );
}

// YYYY-MM-DD in the browser's time zone: "today" is the user's own day.
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shiftDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return localDate(new Date(y, m - 1, d + days));
}

export function formatDue(due: string, today: string): string {
  if (due === today) return "Today";
  if (due === shiftDays(today, -1)) return "Yesterday";
  if (due === shiftDays(today, 1)) return "Tomorrow";
  const [y, m, d] = due.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(y !== Number(today.slice(0, 4)) ? { year: "numeric" } : {}) });
}

const PRIORITY_LABEL: Record<TaskPriority, string> = { high: "High", medium: "Medium", low: "Low" };
const PRIORITY_CLASS: Record<TaskPriority, string> = {
  high: "text-rose-300 border-rose-500/40 bg-rose-500/10",
  medium: "text-ink-300 border-ink-700",
  low: "text-ink-500 border-ink-800",
};
const STATUS_LABEL: Record<TaskStatus, string> = { todo: "To do", doing: "Doing", done: "Done", cancelled: "Cancelled" };

type Group = { key: string; label: string; tasks: Task[]; collapsible?: boolean; tone?: string };

function groupTasks(tasks: Task[], today: string): Group[] {
  const open = tasks.filter((t) => t.status === "todo" || t.status === "doing");
  const overdue = open.filter((t) => t.due_date && t.due_date < today);
  const dueToday = open.filter((t) => t.due_date === today);
  const high = open.filter((t) => t.priority === "high" && !overdue.includes(t) && !dueToday.includes(t));
  const other = open.filter((t) => !overdue.includes(t) && !dueToday.includes(t) && !high.includes(t));
  return [
    { key: "overdue", label: "Overdue", tasks: overdue, tone: "text-rose-300" },
    { key: "today", label: "Today", tasks: dueToday, tone: "text-amber-300" },
    { key: "high", label: "High priority", tasks: high },
    { key: "other", label: "Other", tasks: other, collapsible: true },
    { key: "done", label: "Done · last 7 days", tasks: tasks.filter((t) => t.status === "done"), collapsible: true },
  ].filter((g) => g.tasks.length > 0);
}

const inputClass =
  "bg-ink-950 border border-ink-800 focus:border-accent-500/60 rounded-md px-2.5 py-1.5 text-[13px] text-ink-100 placeholder:text-ink-600 outline-none transition";

// The user's task list: what's due first, mark done with one click (undo for a few
// seconds), add and edit by hand. No AI involved.
export default function TasksView({ refreshKey, onClose, onChanged, menu }: { refreshKey: number; onClose: () => void; onChanged: () => void; menu?: React.ReactNode }) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [undo, setUndo] = useState<{ task: Task; prevStatus: TaskStatus } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const today = localDate(new Date());

  useEffect(() => {
    let cancelled = false;
    fetch("/api/tasks")
      .then((r) => r.json())
      .then((d: { tasks: Task[] }) => { if (!cancelled) setTasks(d.tasks); })
      .catch((e) => { if (!cancelled) setError((e as Error).message); });
    return () => { cancelled = true; };
  }, [refreshKey]);

  useEffect(() => () => { if (undoTimer.current) clearTimeout(undoTimer.current); }, []);

  async function request(method: string, body?: unknown, query = ""): Promise<Task | null> {
    const r = await fetch(`/api/tasks${query}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error ?? `Request failed (${r.status})`);
    return d.task ?? null;
  }

  async function save(id: number, values: Record<string, unknown>): Promise<boolean> {
    const before = tasks;
    setTasks((list) => list?.map((t) => (t.id === id ? ({ ...t, ...values } as Task) : t)) ?? null);
    try {
      await request("PATCH", { id, values });
      setError(null);
      onChanged();
      return true;
    } catch (e) {
      setTasks(before);
      setError((e as Error).message);
      return false;
    }
  }

  async function toggleDone(t: Task) {
    const done = t.status === "done";
    const ok = await save(t.id, { status: done ? "todo" : "done" });
    if (!ok || done) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo({ task: t, prevStatus: t.status });
    undoTimer.current = setTimeout(() => setUndo(null), 6000);
  }

  async function undoDone() {
    if (!undo) return;
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(null);
    await save(undo.task.id, { status: undo.prevStatus });
  }

  async function remove(t: Task) {
    if (!confirm(`Delete "${t.title}"? This can't be undone.`)) return;
    try {
      await request("DELETE", undefined, `?id=${t.id}`);
      setTasks((list) => list?.filter((x) => x.id !== t.id) ?? null);
      setOpenId(null);
      setError(null);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const groups = tasks ? groupTasks(tasks, today) : [];
  const openCount = tasks?.filter((t) => t.status === "todo" || t.status === "doing").length ?? 0;
  const dueCount = tasks?.filter((t) => (t.status === "todo" || t.status === "doing") && t.due_date && t.due_date <= today).length ?? 0;

  return (
    <main className="flex-1 flex flex-col min-w-0 chat-surface relative">
      <header className="border-b border-blend px-3 md:px-6 h-14 md:h-16 flex items-center gap-2.5 md:gap-3">
        {menu}
        <div className="shrink-0 w-8 h-8 md:w-9 md:h-9 rounded-lg bg-accent-500/15 text-accent-300 ring-1 ring-accent-500/30 flex items-center justify-center">
          <TasksIcon size={16} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-ink-100 leading-tight">Tasks</div>
          <div className="text-[11.5px] text-ink-500">
            {tasks ? `${openCount} open${dueCount ? ` · ${dueCount} due today or overdue` : ""}` : "Your task list"}
          </div>
        </div>
        <button
          onClick={onClose}
          className="text-ink-400 hover:text-ink-100 hover:bg-ink-900 rounded-md p-1.5 transition"
          title="Back to the chat"
          aria-label="Close tasks"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-3 md:px-6 py-4 md:py-5">
        <div className="max-w-3xl mx-auto">
          <AddTask onAdd={async (values) => {
            try {
              const task = await request("POST", values);
              if (task) setTasks((list) => (list ? [...list, task] : [task]));
              setError(null);
              onChanged();
              return true;
            } catch (e) {
              setError((e as Error).message);
              return false;
            }
          }} />

          {error && <div className="mt-3 text-[12.5px] text-rose-300">{error}</div>}

          {tasks === null ? (
            <div className="mt-5 text-[13px] text-ink-500">Loading…</div>
          ) : groups.length === 0 ? (
            <div className="mt-5 text-[13px] text-ink-500 leading-relaxed">
              No tasks yet. Add one above, or ask an expert, e.g. “add a task: call the bank by Friday”.
              Experts add tasks only when you ask or agree; here you see them all and mark them done.
            </div>
          ) : (
            groups.map((g) => {
              const isOpen = !g.collapsible || expanded[g.key];
              return (
                <section key={g.key} className="mt-5">
                  <button
                    onClick={() => g.collapsible && setExpanded((e) => ({ ...e, [g.key]: !e[g.key] }))}
                    className={`flex items-center gap-1.5 mb-2 text-[10.5px] uppercase tracking-wider font-semibold ${g.tone ?? "text-ink-400"} ${g.collapsible ? "hover:text-ink-200" : "cursor-default"}`}
                    aria-expanded={g.collapsible ? isOpen : undefined}
                  >
                    {g.collapsible && (
                      <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" className={`transition-transform ${isOpen ? "rotate-90" : ""}`} aria-hidden>
                        <path d="M5 3l5 5-5 5" />
                      </svg>
                    )}
                    {g.label} · {g.tasks.length}
                  </button>
                  {isOpen && (
                    <div className="rounded-xl border border-ink-800 bg-ink-925 overflow-hidden">
                      {g.tasks.map((t) => (
                        <TaskRow
                          key={t.id}
                          task={t}
                          today={today}
                          open={openId === t.id}
                          onToggleOpen={() => setOpenId(openId === t.id ? null : t.id)}
                          onToggleDone={() => toggleDone(t)}
                          onSave={async (values) => { if (await save(t.id, values)) setOpenId(null); }}
                          onDelete={() => remove(t)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      </div>

      {undo && (
        <div className="absolute bottom-5 left-1/2 -translate-x-1/2 flex items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 shadow-elev-1 px-3.5 py-2 text-[12.5px] text-ink-200 max-w-[90%]">
          <span className="truncate">Done: {undo.task.title}</span>
          <button onClick={undoDone} className="text-accent-300 hover:text-accent-200 font-medium shrink-0">Undo</button>
        </div>
      )}
    </main>
  );
}

function AddTask({ onAdd }: { onAdd: (values: Record<string, unknown>) => Promise<boolean> }) {
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    const ok = await onAdd({ title, priority, ...(due ? { due_date: due } : {}) });
    setBusy(false);
    if (ok) {
      setTitle("");
      setDue("");
      setPriority("medium");
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Add a task…"
        maxLength={200}
        className={`${inputClass} basis-full md:basis-auto flex-1 min-w-[200px]`}
        aria-label="New task"
      />
      <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={`${inputClass} flex-1 md:flex-none md:w-[140px]`} aria-label="Due date" title="Due date (optional)" />
      <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)} className={inputClass} aria-label="Priority">
        {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
      </select>
      <button
        type="submit"
        disabled={!title.trim() || busy}
        className="px-3 py-1.5 rounded-md bg-accent-600 hover:bg-accent-500 disabled:opacity-40 disabled:hover:bg-accent-600 text-white text-[12.5px] font-medium transition"
      >
        Add
      </button>
    </form>
  );
}

function TaskRow({ task: t, today, open, onToggleOpen, onToggleDone, onSave, onDelete }: {
  task: Task;
  today: string;
  open: boolean;
  onToggleOpen: () => void;
  onToggleDone: () => void;
  onSave: (values: Record<string, unknown>) => void;
  onDelete: () => void;
}) {
  const done = t.status === "done";
  const overdue = !done && t.due_date && t.due_date < today;
  const dueToday = !done && t.due_date === today;
  return (
    <div className="border-b border-ink-850 last:border-b-0">
      <div className={`flex items-start gap-3 px-4 py-2.5 transition ${open ? "bg-ink-900" : "hover:bg-ink-900"}`}>
        <button
          onClick={onToggleDone}
          className={`mt-0.5 w-[18px] h-[18px] rounded-full border flex items-center justify-center shrink-0 transition ${
            done ? "bg-accent-500 border-accent-500 text-white" : "border-ink-600 hover:border-accent-400 text-transparent hover:text-accent-300"
          }`}
          title={done ? "Not done yet" : "Mark as done"}
          aria-label={done ? `Reopen ${t.title}` : `Mark ${t.title} as done`}
        >
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M3.5 8.5l3 3 6-7" />
          </svg>
        </button>
        <button onClick={onToggleOpen} aria-expanded={open} className="min-w-0 flex-1 text-left">
          <div className={`text-[13.5px] ${done ? "text-ink-500 line-through" : "text-ink-100"}`}>{t.title}</div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-[11.5px] text-ink-500">
            {t.status === "doing" && <span className="px-1.5 py-px rounded border border-accent-500/40 bg-accent-500/10 text-accent-200 text-[10.5px]">Doing</span>}
            {t.due_date && (
              <span className={overdue ? "text-rose-300" : dueToday ? "text-amber-300" : ""}>{formatDue(t.due_date, today)}</span>
            )}
            {!done && <span className={`px-1.5 py-px rounded border text-[10.5px] ${PRIORITY_CLASS[t.priority]}`}>{PRIORITY_LABEL[t.priority]}</span>}
            {t.estimate_min ? <span>{t.estimate_min} min</span> : null}
            {t.notes && <span title={t.notes}>· notes</span>}
            <span className="text-ink-600">· {t.created_by_name}</span>
          </div>
        </button>
      </div>
      {open && <TaskEditor task={t} onSave={onSave} onCancel={onToggleOpen} onDelete={onDelete} />}
    </div>
  );
}

function TaskEditor({ task: t, onSave, onCancel, onDelete }: {
  task: Task;
  onSave: (values: Record<string, unknown>) => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const [title, setTitle] = useState(t.title);
  const [notes, setNotes] = useState(t.notes ?? "");
  const [status, setStatus] = useState<TaskStatus>(t.status);
  const [priority, setPriority] = useState<TaskPriority>(t.priority);
  const [due, setDue] = useState(t.due_date ?? "");
  const [estimate, setEstimate] = useState(t.estimate_min ? String(t.estimate_min) : "");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const values: Record<string, unknown> = {};
    if (title.trim() !== t.title) values.title = title;
    if ((notes.trim() || null) !== t.notes) values.notes = notes;
    if (status !== t.status) values.status = status;
    if (priority !== t.priority) values.priority = priority;
    if ((due || null) !== t.due_date) values.due_date = due || null;
    const est = estimate.trim() ? Number(estimate) : null;
    if (est !== t.estimate_min) values.estimate_min = est;
    if (Object.keys(values).length) onSave(values);
    else onCancel();
  }

  return (
    <form onSubmit={submit} className="px-4 pb-4 pl-[46px] bg-ink-900 flex flex-col gap-2.5">
      <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} className={inputClass} aria-label="Title" />
      <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Notes" maxLength={5000} className={`${inputClass} resize-y`} aria-label="Notes" />
      <div className="flex flex-wrap items-center gap-2">
        <select value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)} className={inputClass} aria-label="Status">
          {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)} className={inputClass} aria-label="Priority">
          {(Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
        </select>
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className={`${inputClass} w-[140px]`} aria-label="Due date" />
        <label className="flex items-center gap-1.5 text-[12px] text-ink-500">
          <input type="number" min={1} max={10000} value={estimate} onChange={(e) => setEstimate(e.target.value)} className={`${inputClass} w-[72px]`} aria-label="Estimate in minutes" />
          min
        </label>
      </div>
      <div className="flex items-center gap-2 text-[11.5px] text-ink-600">
        <span className="flex-1">Added by {t.created_by_name}</span>
        <button type="button" onClick={onDelete} className="text-[12px] text-ink-400 hover:text-rose-300 hover:bg-rose-500/10 px-2.5 py-1 rounded-md transition">Delete</button>
        <button type="button" onClick={onCancel} className="text-[12px] text-ink-400 hover:text-ink-100 hover:bg-ink-850 px-2.5 py-1 rounded-md transition">Cancel</button>
        <button type="submit" className="text-[12px] px-3 py-1 rounded-md bg-accent-600 hover:bg-accent-500 text-white font-medium transition">Save</button>
      </div>
    </form>
  );
}
