"use client";

import type { TaskChange } from "@/lib/types";
import { TasksIcon, formatDue, localDate } from "./TasksView";

const FIELD_LABEL: Record<string, string> = {
  title: "Title",
  notes: "Notes",
  status: "Status",
  priority: "Priority",
  due_date: "Due",
  estimate_min: "Estimate",
};

function show(field: string, value: unknown, today: string): string {
  if (value === null || value === undefined || value === "") return "none";
  if (field === "due_date" && typeof value === "string") return formatDue(value, today);
  if (field === "estimate_min") return `${value} min`;
  if (field === "notes") return String(value).length > 60 ? `${String(value).slice(0, 60)}…` : String(value);
  return String(value);
}

// Tasks the expert added or changed during this reply, shown under it.
export default function TasksCard({ changes }: { changes: TaskChange[] }) {
  const today = localDate(new Date());
  return (
    <div className="mt-2 rounded-xl border border-ink-800 bg-ink-925 overflow-hidden">
      <div className="flex items-center gap-1.5 px-3 py-1.5 text-[10.5px] uppercase tracking-wider text-ink-400 font-semibold border-b border-ink-850">
        <TasksIcon size={11} />
        Tasks · {changes.length}
      </div>
      {changes.map((c) => (
        <div key={c.task.id} className="flex items-start gap-2 px-3 py-1.5 border-b border-ink-850 last:border-b-0">
          <span
            className={`mt-px text-[10px] px-1.5 py-px rounded border shrink-0 ${
              c.action === "added" ? "text-emerald-300 bg-emerald-500/10 border-emerald-500/30" : "text-amber-300 bg-amber-500/10 border-amber-500/30"
            }`}
          >
            {c.action === "added" ? "new" : "changed"}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] text-ink-100">{c.task.title}</div>
            <div className="text-[11.5px] text-ink-500 mt-0.5">
              {c.action === "added"
                ? [
                    c.task.due_date ? `Due ${formatDue(c.task.due_date, today)}` : null,
                    c.task.priority ? `${c.task.priority} priority` : null,
                    c.task.estimate_min ? `${c.task.estimate_min} min` : null,
                  ].filter(Boolean).join(" · ")
                : Object.entries(c.changed ?? {})
                    .map(([f, [before, after]]) => `${FIELD_LABEL[f] ?? f}: ${show(f, before, today)} → ${show(f, after, today)}`)
                    .join(" · ")}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
