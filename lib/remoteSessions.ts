// "Continue in the Claude app": an expert in Claude Code with Remote Control, run in the background
// for one chat (or for an expert's new chat). Claude Code's interactive mode needs a terminal and
// Remote Control has to be turned on by typing /remote-control into the running session (only
// that brings a resumed chat's history to the phone), so it runs in tmux, on a tmux server of its
// own (-L), which outlives an app restart. The session's claude.ai URL is read from the screen.
// One session per chat; it stops after IDLE_MS without any screen output (a message from the
// phone or a reply both draw on the screen, copied to a log whose mtime is the last activity).
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { DATA_DIR } from "./dataDir";
import { planExpertSession } from "./expertSession.ts";

const run = promisify(execFile);
const SOCKET = "expert-chat";
const DIR = path.join(os.tmpdir(), "expert-chat-remote");
const IDLE_MS = 4 * 60 * 60 * 1000;
const START_TIMEOUT_MS = 60_000;
const URL_RE = /https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]+/g;

export interface RemoteSession {
  url: string;
  startedAt: string;
}

interface Entry extends RemoteSession {
  log: string;
}

const key = (expertId: string, chatId: string | null) => `${expertId}__${chatId ?? "new"}`;
const entryFile = (k: string) => path.join(DIR, `${k}.json`);
// "=" matches the name exactly; a pane needs the window part (":") too.
const pane = (k: string) => `=${k}:`;

function tmux(...args: string[]) {
  return run("tmux", ["-L", SOCKET, ...args]);
}

async function alive(k: string): Promise<boolean> {
  try {
    await tmux("has-session", "-t", `=${k}`);
    return true;
  } catch {
    return false;
  }
}

async function kill(k: string) {
  await tmux("kill-session", "-t", `=${k}`).catch(() => {});
}

async function screen(k: string): Promise<string> {
  // -J joins wrapped lines, so a long URL stays in one piece.
  return (await tmux("capture-pane", "-p", "-J", "-t", pane(k))).stdout;
}

function readEntry(k: string): Entry | null {
  try {
    return JSON.parse(fs.readFileSync(entryFile(k), "utf-8"));
  } catch {
    return null;
  }
}

async function sweepIdle() {
  let names: string[];
  try {
    names = fs.readdirSync(DIR).filter((n) => n.endsWith(".json"));
  } catch {
    return;
  }
  for (const n of names) {
    const k = n.slice(0, -5);
    const e = readEntry(k);
    if (!e || !(await alive(k))) continue;
    let last = Date.parse(e.startedAt);
    try {
      last = Math.max(last, fs.statSync(e.log).mtimeMs);
    } catch {
      // no log: count from the start
    }
    if (Date.now() - last > IDLE_MS) await kill(k);
  }
}

const g = globalThis as { __expertChatRemoteSweep?: NodeJS.Timeout };
function ensureSweeper() {
  if (g.__expertChatRemoteSweep) return;
  g.__expertChatRemoteSweep = setInterval(() => void sweepIdle(), 10 * 60 * 1000);
  g.__expertChatRemoteSweep.unref();
}

export async function getRemoteSession(expertId: string, chatId: string | null): Promise<RemoteSession | null> {
  ensureSweeper();
  await sweepIdle();
  const k = key(expertId, chatId);
  const e = readEntry(k);
  return e?.url && (await alive(k)) ? { url: e.url, startedAt: e.startedAt } : null;
}

export async function stopRemoteSession(expertId: string, chatId: string | null): Promise<void> {
  await kill(key(expertId, chatId));
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startRemoteSession(
  expertId: string,
  chatId: string | null,
): Promise<RemoteSession & { note: string | null }> {
  const existing = await getRemoteSession(expertId, chatId);
  if (existing) return { ...existing, note: null };

  const plan = await planExpertSession({ appDir: process.cwd(), dataDir: DATA_DIR, expertId, chatId });
  fs.mkdirSync(DIR, { recursive: true });
  const k = key(expertId, chatId);
  await kill(k);
  const log = path.join(DIR, `${k}.log`);
  fs.writeFileSync(log, "");

  const command = `exec env -u ANTHROPIC_API_KEY claude ${plan.args.map(quote).join(" ")}`;
  try {
    await tmux("new-session", "-d", "-s", k, "-x", "200", "-y", "50", "-c", plan.cwd, command);
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(missing ? "tmux is missing on this machine (sudo apt-get install tmux)." : `Could not start Claude Code: ${(e as Error).message}`);
  }
  await tmux("pipe-pane", "-o", "-t", pane(k), `cat >> ${quote(log)}`).catch(() => {});

  // Written right away, so an older entry's link is never paired with this session.
  const entry: Entry = { url: "", log, startedAt: new Date().toISOString() };
  fs.writeFileSync(entryFile(k), JSON.stringify(entry));
  const fail = async (message: string): Promise<never> => {
    await kill(k);
    throw new Error(message);
  };
  try {
    let commandSent = false;
    let enabled = false;
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(700);
      const text = await screen(k).catch(() => null);
      if (text === null) return fail("Claude Code stopped right after starting.");
      if (commandSent) {
        const url = [...text.matchAll(URL_RE)].pop()?.[0];
        if (url && text.includes("/remote-control is active")) {
          entry.url = url;
          fs.writeFileSync(entryFile(k), JSON.stringify(entry));
          ensureSweeper();
          return { url, startedAt: entry.startedAt, note: plan.note };
        }
        if (!enabled && text.includes("Enable Remote Control") && text.includes("enter to confirm")) {
          await tmux("send-keys", "-t", pane(k), "Enter");
          enabled = true;
        }
        continue;
      }
      // A question before the session is ready, e.g. whether to trust the memory folder's
      // repository: nobody can answer it here.
      if (text.includes("enter to confirm")) {
        // Trust given to a folder added with --add-dir holds for one session only; trust given
        // where Claude Code starts lasts, for that folder's whole repository.
        const joined = text.replace(/\s+/g, " ");
        const dir = joined.match(/repository at (\S+?)\.(?:\s|$)/)?.[1] ?? joined.match(/(?:Adding a new directory|Accessing workspace): (\S+)/)?.[1];
        return fail(
          `Claude Code asks whether to trust ${dir ?? "a folder"} and can't ask that here. Answer it once for good in a terminal: ` +
            `\`cd ${dir ?? "<that folder>"} && claude\`, choose Yes, then /exit, and try again.`,
        );
      }
      // Ready for input: the mode line under the prompt is drawn.
      if (text.includes("don't ask on")) {
        await tmux("send-keys", "-t", pane(k), "-l", `/remote-control ${plan.name}`);
        await sleep(300);
        await tmux("send-keys", "-t", pane(k), "Enter");
        commandSent = true;
      }
    }
  } catch (e) {
    // A tmux call failed: don't leave the half-started session behind.
    await kill(k);
    throw e;
  }
  const tail = (await screen(k).catch(() => "")).split("\n").map((l) => l.trim()).filter(Boolean).slice(-4).join(" · ");
  return fail(`Claude Code didn't start Remote Control${tail ? `: ${tail}` : "."}`);
}
