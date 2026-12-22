"use client";
import { useEffect, useRef, useState } from "react";

// Answers to parts of an expert's reply: a question the expert marked ⟦…⟧ or any text the user
// selected. They wait as chips by the input and go out as Markdown quotes before the message.
export interface Reply {
  id: string;
  msgIndex: number;
  quote: string;
  answer: string;
}

// The expert's ⟦question⟧ marks become links to "#reply", which Message renders as a mark.
export const REPLY_HREF = "#reply";

export function markQuestions(content: string): string {
  return content.replace(/⟦([^⟦⟧\n]+)⟧/g, (_, q: string) => `[${q.replace(/([[\]\\])/g, "\\$1")}](${REPLY_HREF})`);
}

export function stripQuestionMarks(text: string): string {
  return text.replace(/[⟦⟧]/g, "");
}

export function formatReplies(replies: Reply[], text: string): string {
  const parts = replies
    .filter((r) => r.answer.trim())
    .map((r) => `${quoteLines(r.quote)}\n${r.answer.trim()}`);
  if (text.trim()) parts.push(text.trim());
  return parts.join("\n\n");
}

function quoteLines(quote: string): string {
  return quote
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
}

export const normalizeQuote = (s: string) => s.replace(/\s+/g, " ").trim();

// Finds the quote in the rendered text of a reply. Whitespace is ignored on both sides, because
// the rendered DOM and a selection's text break paragraphs, list items and code differently.
export function findTextRange(root: HTMLElement, quote: string): Range | null {
  const target = quote.replace(/\s+/g, "");
  if (!target) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let flat = "";
  const at: { node: Text; offset: number }[] = [];
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const t = n.data;
    for (let i = 0; i < t.length; i++) {
      if (/\s/.test(t[i])) continue;
      flat += t[i];
      at.push({ node: n, offset: i });
    }
  }
  const idx = flat.indexOf(target);
  if (idx < 0) return null;
  const start = at[idx];
  const end = at[idx + target.length - 1];
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range;
}

export function replyRoot(container: HTMLElement | null, msgIndex: number): HTMLElement | null {
  return container?.querySelector<HTMLElement>(`[data-msg="${msgIndex}"] [data-reply-root]`) ?? null;
}

// Paints ranges with the CSS Custom Highlight API: nothing is added to the DOM, so the
// memoised markdown of a reply never re-renders for it.
export function paintHighlight(name: string, ranges: Range[]) {
  const registry = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const HighlightCtor = (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!registry || !HighlightCtor) return;
  if (ranges.length === 0) registry.delete(name);
  else registry.set(name, new HighlightCtor(...ranges));
}

const storageKey = (chatId: string) => `expert-chat:replies:${chatId}`;

export function loadReplies(chatId: string): Reply[] {
  try {
    const raw = localStorage.getItem(storageKey(chatId));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveReplies(chatId: string, replies: Reply[]) {
  try {
    if (replies.length === 0) localStorage.removeItem(storageKey(chatId));
    else localStorage.setItem(storageKey(chatId), JSON.stringify(replies));
  } catch {}
}

export interface EditorState {
  msgIndex: number;
  quote: string;
  answer: string;
  replyId?: string;
  top: number;
  left: number;
}

export function ReplyEditor({
  state,
  width,
  onSave,
  onDelete,
  onClose,
}: {
  state: EditorState;
  width: number;
  onSave: (answer: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [answer, setAnswer] = useState(state.answer);
  const boxRef = useRef<HTMLDivElement>(null);
  const answerRef = useRef(answer);
  answerRef.current = answer;

  // A click outside keeps what was typed rather than throwing it away.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        if (answerRef.current.trim()) onSave(answerRef.current);
        else onClose();
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [onSave, onClose]);

  return (
    <div
      ref={boxRef}
      className="absolute z-30 rounded-xl border border-accent-500/50 bg-ink-925 shadow-elev-3 ring-4 ring-accent-500/10 p-2.5 animate-fade-up"
      style={{ top: state.top, left: state.left, width }}
    >
      <div className="text-[11.5px] text-ink-400 border-l-2 border-accent-400/60 pl-2 mb-2 line-clamp-2">{state.quote}</div>
      <textarea
        autoFocus
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (answer.trim()) onSave(answer);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="Your answer…"
        rows={Math.min(8, Math.max(2, answer.split("\n").length))}
        className="w-full bg-ink-900 border border-ink-800 rounded-lg px-2.5 py-1.5 text-[13.5px] text-ink-100 resize-none focus:outline-none focus:border-accent-500/50 placeholder:text-ink-500 leading-relaxed"
      />
      <div className="flex items-center gap-1.5 mt-1.5">
        <span className="text-[10.5px] text-ink-500 font-mono mr-auto hidden md:inline">
          <kbd className="text-ink-300">↵</kbd> save · <kbd className="text-ink-300">esc</kbd> cancel
        </span>
        {state.replyId && (
          <button onClick={onDelete} className="text-[12px] text-ink-400 hover:text-rose-300 px-2.5 py-1 rounded-md hover:bg-ink-850 transition">
            Remove
          </button>
        )}
        <button onClick={onClose} className="text-[12px] text-ink-300 hover:text-ink-100 px-2.5 py-1 rounded-md hover:bg-ink-850 transition">
          Cancel
        </button>
        <button
          onClick={() => onSave(answer)}
          disabled={!answer.trim()}
          className="text-[12px] bg-gradient-to-br from-accent-400 to-accent-600 hover:from-accent-300 hover:to-accent-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-medium px-3 py-1 rounded-md transition"
        >
          Save
        </button>
      </div>
    </div>
  );
}

export function ReplyChip({ reply, onOpen, onRemove }: { reply: Reply; onOpen: () => void; onRemove: () => void }) {
  return (
    <div className="flex items-center gap-1.5 max-w-full rounded-lg border border-ink-800 bg-ink-925 pl-2.5 pr-1 py-1">
      <button onClick={onOpen} className="flex items-center gap-1.5 min-w-0 text-left" title={`${reply.quote}\n\n${reply.answer}`}>
        <span className="text-accent-300 shrink-0 text-[12px]">↳</span>
        <span className="text-[12px] text-ink-400 truncate max-w-[140px] md:max-w-[200px]">{reply.quote}</span>
        <span className="text-ink-600 shrink-0">·</span>
        <span className="text-[12px] text-ink-200 truncate max-w-[140px] md:max-w-[220px]">{reply.answer}</span>
      </button>
      <button
        onClick={onRemove}
        className="shrink-0 w-5 h-5 rounded text-ink-500 hover:text-ink-100 hover:bg-ink-850 flex items-center justify-center transition"
        title="Remove answer"
        aria-label="Remove answer"
      >
        <svg width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M3 3l10 10M13 3L3 13" />
        </svg>
      </button>
    </div>
  );
}

// The user's own message: answers sent as quotes are shown as quote blocks the user can click to
// go back to the quoted text.
export function UserContent({ content }: { content: string }) {
  const blocks: { quote?: string; text: string }[] = [];
  const lines = content.split("\n");
  let i = 0;
  while (i < lines.length) {
    if (lines[i].startsWith("> ")) {
      const q: string[] = [];
      while (i < lines.length && lines[i].startsWith("> ")) q.push(lines[i++].slice(2));
      blocks.push({ quote: q.join("\n"), text: "" });
    } else {
      const t: string[] = [];
      while (i < lines.length && !lines[i].startsWith("> ")) t.push(lines[i++]);
      const text = t.join("\n").replace(/^\n+|\n+$/g, "");
      const last = blocks[blocks.length - 1];
      if (last && last.quote !== undefined && !last.text) last.text = text;
      else if (text) blocks.push({ text });
    }
  }
  if (!blocks.some((b) => b.quote !== undefined)) {
    return <div className="whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed text-[14px]">{content}</div>;
  }
  return (
    <div className="space-y-2.5">
      {blocks.map((b, k) => (
        <div key={k}>
          {b.quote !== undefined && (
            <button
              type="button"
              data-quote={b.quote}
              className="block w-full text-left border-l-2 border-white/50 pl-2 mb-1 text-[12.5px] text-white/75 hover:text-white line-clamp-3 transition"
              title="Show in the reply"
            >
              {b.quote}
            </button>
          )}
          {b.text && <div className="whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed text-[14px]">{b.text}</div>}
        </div>
      ))}
    </div>
  );
}
