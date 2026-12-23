import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import crypto from "node:crypto";
import type { McpConfig } from "./mcp";

// One-shot, tool-less calls (expert drafting).
const ONESHOT_FLAGS = [
  "--tools", "",
  "--no-session-persistence",
  "--permission-mode", "dontAsk",
  // Disable any MCP servers (Gmail/Drive/Calendar from Claude.ai integration etc.)
  // so spawned claude doesn't hallucinate "I can save to Drive" capabilities.
  "--strict-mcp-config",
];

// The CLI runs in an empty folder of its own, not the app's (where .env and the code are),
// so nothing is readable by default; it must stay the same path, because the CLI keeps
// resumable sessions per working directory.
export const CLI_CWD = path.join(os.tmpdir(), "expert-chat-cli");

function cliCwd(): string {
  fs.mkdirSync(CLI_CWD, { recursive: true });
  return CLI_CWD;
}

// dontAsk refuses every tool call these rules don't allow, so they are the expert's real
// limits: file tools only in its own folders, its MCP servers, the web tools it was given.
// Rules are one comma-separated argument; a folder whose path would break a rule gets none.
export function permissionRules(opts: { tools: string[]; readDirs: string[]; editDirs: string[]; mcpServers: string[] }): string[] {
  const rule = (tool: string, dir: string) => {
    const abs = path.resolve(dir);
    if (/[,()\s]/.test(abs)) {
      console.warn(`[claude] no ${tool} access to ${abs}: the path can't be written as a permission rule`);
      return [];
    }
    return [`${tool}(/${abs}/**)`];
  };
  return [
    ...(opts.tools.includes("Read") ? [...opts.readDirs, ...opts.editDirs].flatMap((d) => rule("Read", d)) : []),
    ...(opts.tools.includes("Edit") ? opts.editDirs.flatMap((d) => rule("Edit", d)) : []),
    ...opts.tools.filter((t) => t === "WebFetch" || t === "WebSearch"),
    ...opts.mcpServers.map((name) => `mcp__${name}`),
  ];
}

function spawnEnv(): NodeJS.ProcessEnv {
  const { ANTHROPIC_API_KEY: _drop, ...rest } = process.env;
  return rest;
}

export interface ClaudeRunOptions {
  prompt: string;
  systemPrompt: string;
  model: string;
}

export async function runClaudeJson(opts: ClaudeRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn("claude", [
      "-p", opts.prompt,
      "--system-prompt", opts.systemPrompt,
      "--model", opts.model,
      "--output-format", "json",
      ...ONESHOT_FLAGS,
    ], { stdio: ["ignore", "pipe", "pipe"], env: spawnEnv(), cwd: cliCwd() });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`claude exited ${code}: ${stderr || stdout}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        if (parsed.is_error) {
          reject(new Error(parsed.result || "claude returned error"));
          return;
        }
        resolve(String(parsed.result ?? ""));
      } catch {
        reject(new Error(`Bad claude JSON: ${stdout.slice(0, 500)}`));
      }
    });
  });
}

export type ChatStreamEvent =
  | { type: "text"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_use"; id: string; name: string; input?: any }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean }
  | { type: "stage"; kind: "spawning" | "connected" }
  | { type: "heartbeat" }
  | { type: "error"; message: string }
  | { type: "result"; sessionId: string | null; isError: boolean; numTurns: number; message: string };

export interface StreamChatOptions extends ClaudeRunOptions {
  tools?: string[];
  // Folders the file tools may read; editDirs may also be written.
  readDirs?: string[];
  editDirs?: string[];
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  signal?: AbortSignal;
  resume?: string;
  persistSession?: boolean;
  mcpConfig?: McpConfig | null;
}

export function streamClaudeChat(opts: StreamChatOptions): {
  events: AsyncGenerator<ChatStreamEvent>;
  done: Promise<void>;
} {
  // Write system prompt to a temp file. Passing it via --system-prompt as an
  // argv string fails with E2BIG once the transcript pushes past ~128 KB
  // (Linux MAX_ARG_STRLEN). --system-prompt-file reads from disk, no limit.
  const sysPromptFile = path.join(os.tmpdir(), `expert-chat-sys-${crypto.randomUUID()}.txt`);
  fs.writeFileSync(sysPromptFile, opts.systemPrompt, "utf8");

  const tools = opts.tools && opts.tools.length > 0 ? opts.tools.join(" ") : "";
  const args = [
    "-p",
    "--system-prompt-file", sysPromptFile,
    "--model", opts.model,
    "--output-format", "stream-json",
    "--include-partial-messages",
    "--verbose",
    "--tools", tools,
    "--permission-mode", "dontAsk",
    "--strict-mcp-config",
  ];
  const rules = permissionRules({
    tools: opts.tools ?? [],
    readDirs: opts.readDirs ?? [],
    editDirs: opts.editDirs ?? [],
    mcpServers: Object.keys(opts.mcpConfig?.mcpServers ?? {}),
  });
  if (rules.length > 0) args.push("--allowedTools", rules.join(","));
  if (opts.resume) {
    args.push("--resume", opts.resume);
  } else if (!opts.persistSession) {
    args.push("--no-session-persistence");
  }
  for (const dir of [...(opts.editDirs ?? []), ...(opts.readDirs ?? [])]) {
    args.push("--add-dir", path.resolve(dir));
  }
  if (opts.effort) {
    args.push("--effort", opts.effort);
  }
  let mcpConfigFile: string | null = null;
  if (opts.mcpConfig) {
    mcpConfigFile = path.join(os.tmpdir(), `expert-chat-mcp-${crypto.randomUUID()}.json`);
    fs.writeFileSync(mcpConfigFile, JSON.stringify(opts.mcpConfig), "utf8");
    args.push("--mcp-config", mcpConfigFile);
  }

  // Prompt goes via stdin: it carries the prior transcript, which can exceed
  // the ~128 KB argv limit.
  const proc = spawn("claude", args, { stdio: ["pipe", "pipe", "pipe"], env: spawnEnv(), cwd: cliCwd() });
  proc.stdin.on("error", () => {});
  proc.stdin.end(opts.prompt);
  proc.stderr.on("data", (d) => process.stderr.write(`[claude] ${d}`));

  const cleanup = () => {
    fs.promises.unlink(sysPromptFile).catch(() => {});
    if (mcpConfigFile) fs.promises.unlink(mcpConfigFile).catch(() => {});
  };

  // Wire abort: when caller aborts (typically client disconnect), kill the proc.
  if (opts.signal) {
    if (opts.signal.aborted) {
      proc.kill("SIGTERM");
    } else {
      opts.signal.addEventListener("abort", () => {
        try { proc.kill("SIGTERM"); } catch {}
      }, { once: true });
    }
  }

  const done = new Promise<void>((resolve, reject) => {
    proc.on("error", (err) => { cleanup(); reject(err); });
    proc.on("close", (code, sig) => {
      cleanup();
      if (code === 0 || sig === "SIGTERM") resolve();
      else reject(new Error(`claude exited ${code}`));
    });
  });

  async function* events(): AsyncGenerator<ChatStreamEvent> {
    let buffer = "";
    for await (const chunk of proc.stdout) {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let evt: any;
        try {
          evt = JSON.parse(line);
        } catch {
          continue;
        }

        if (evt.type === "stream_event") {
          const inner = evt.event;
          if (inner?.type === "content_block_delta") {
            const d = inner.delta;
            if (d?.type === "text_delta" && typeof d.text === "string") {
              yield { type: "text", delta: d.text };
            } else if (d?.type === "thinking_delta" && typeof d.thinking === "string") {
              yield { type: "thinking_delta", delta: d.thinking };
            }
          }
        } else if (evt.type === "assistant") {
          const blocks = evt.message?.content ?? [];
          for (const block of blocks) {
            if (block?.type === "tool_use") {
              yield {
                type: "tool_use",
                id: String(block.id ?? ""),
                name: String(block.name ?? "tool"),
                input: block.input,
              };
            }
          }
        } else if (evt.type === "user") {
          // Tool results come back wrapped in user-typed messages.
          const blocks = evt.message?.content ?? [];
          for (const block of blocks) {
            if (block?.type === "tool_result") {
              const raw = block.content;
              let content = "";
              if (typeof raw === "string") {
                content = raw;
              } else if (Array.isArray(raw)) {
                content = raw
                  .map((b: any) => (typeof b === "string" ? b : (b?.text ?? JSON.stringify(b))))
                  .join("");
              } else if (raw != null) {
                content = JSON.stringify(raw);
              }
              yield {
                type: "tool_result",
                toolUseId: String(block.tool_use_id ?? ""),
                content,
                isError: Boolean(block.is_error),
              };
            }
          }
        } else if (evt.type === "result") {
          const errors = Array.isArray(evt.errors) ? evt.errors.join("; ") : "";
          yield {
            type: "result",
            sessionId: typeof evt.session_id === "string" ? evt.session_id : null,
            isError: Boolean(evt.is_error),
            numTurns: typeof evt.num_turns === "number" ? evt.num_turns : 0,
            message: String(evt.result ?? (errors || "claude error")),
          };
        }
      }
    }
  }

  return { events: events(), done };
}
