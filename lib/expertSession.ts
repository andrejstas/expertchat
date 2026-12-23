// An expert in Claude Code with Remote Control on, to go on in the Claude app: the arguments and
// working directory for `claude`. Used by scripts/expert-session.ts (a terminal) and
// lib/remoteSessions.ts (the "Continue in the Claude app" button), so kept runnable by plain Node.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import matter from "gray-matter";
import { CLI_CWD, permissionRules } from "./claude-cli.ts";
import { isValidExpertId } from "./expertId.ts";
import { loadMemoryInventory } from "./memoryInventory.ts";
import {
  formatCurrentTimeSection,
  formatMemorySection,
  formatSharedRulesSection,
  readSharedRules,
} from "./sharedPrompt.ts";

export interface SessionPlan {
  // Without Remote Control: turned on with the /remote-control command once the session runs,
  // because only that brings a resumed chat's history to the phone (the flag at start doesn't).
  args: string[];
  cwd: string;
  // The session's name in the Claude app.
  name: string;
  // Continues a chat with messages (not a new conversation).
  resumed: boolean;
  // Something the user should know, e.g. the chat's newest messages aren't in its CLI session.
  note: string | null;
}

export async function planExpertSession(opts: {
  appDir: string;
  dataDir: string;
  expertId: string;
  chatId: string | null;
}): Promise<SessionPlan> {
  const { appDir, dataDir, expertId: id, chatId } = opts;
  if (!isValidExpertId(id)) throw new Error(`not an expert id: ${id}`);
  const expertsDir = path.join(dataDir, "experts");
  const expertFile = path.join(expertsDir, `${id}.md`);
  if (!fs.existsSync(expertFile)) throw new Error(`no expert ${id} in ${expertsDir}`);
  const { data, content } = matter(fs.readFileSync(expertFile, "utf-8"));
  const name = String(data.name || id);

  let memoryDir: string | null = null;
  if (typeof data.memoryDir === "string") memoryDir = path.resolve(expertsDir, data.memoryDir);
  else if (data.memoryDir !== false && data.memoryDir !== null) {
    const dir = path.join(dataDir, "memory", id);
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) memoryDir = dir;
  }

  // The same limits as in the app: only these tools exist (no Bash, no MCP servers or claude.ai
  // connectors), and dontAsk refuses any call outside the rules: files only in the memory folder.
  // The mode can be switched during the session (Shift+Tab, or the phone), so the settings below
  // hold in every mode: auto and bypass off, nothing read or written outside the working
  // directories (the empty CLI_CWD and the memory folder).
  const tools = memoryDir ? ["Read", "Edit", "Write", "WebFetch", "WebSearch"] : ["WebFetch", "WebSearch"];
  const rules = permissionRules({ tools, readDirs: [], editDirs: memoryDir ? [memoryDir] : [], mcpServers: [] });
  const locks = {
    disableAutoMode: "disable",
    permissions: {
      disableBypassPermissionsMode: "disable",
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    },
  };
  const common = [
    "--tools", tools.join(","),
    "--permission-mode", "dontAsk",
    "--strict-mcp-config",
    "--allowedTools", rules.join(","),
    "--settings", JSON.stringify(locks),
  ];
  if (memoryDir) common.push("--add-dir", memoryDir);
  const model = typeof data.model === "string" ? data.model : settingsModel(appDir);
  if (model) common.push("--model", model);

  // Runs from the app's CLI folder: a chat's CLI session is found only from there, and the folder
  // is already trusted, so Claude Code doesn't stop to ask (nobody could answer behind the button).
  fs.mkdirSync(CLI_CWD, { recursive: true });

  const chatFile = chatId ? path.join(appDir, "chats", id, `${chatId}.jsonl`) : null;
  const lines = chatFile && fs.existsSync(chatFile)
    ? fs.readFileSync(chatFile, "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const messages = lines.filter((l) => l.type !== "meta").length;

  if (chatId && messages > 0) {
    const sessionFile = path.join(appDir, "chats", id, `${chatId}.session.json`);
    if (!fs.existsSync(sessionFile)) {
      throw new Error("This chat has no Claude Code session to continue: its last reply failed or was stopped. Send a message here first.");
    }
    const session = JSON.parse(fs.readFileSync(sessionFile, "utf-8"));
    const title = lines.find((l) => l.type === "meta")?.title;
    const note = messages === session.messageCount
      ? null
      : `The session holds ${session.messageCount} of this chat's ${messages} messages: the newer ones failed, were stopped or edited.`;
    // A fork: the chat itself stays as it is. A resumed session keeps the expert's prompt.
    return {
      args: ["--resume", session.sessionId, "--fork-session", ...common],
      cwd: CLI_CWD,
      name: title ? `${name}: ${title}` : name,
      resumed: true,
      note,
    };
  }

  const inventory = await loadMemoryInventory(memoryDir);
  let prompt = content.trim();
  const shared = readSharedRules(path.join(dataDir, "shared.md"));
  if (shared) prompt += `\n\n${formatSharedRulesSection(shared)}`;
  prompt += `\n\n# This conversation\n\nIt runs in Claude Code instead of the Expert Chat app, often from the Claude app on the user's phone. Markdown renders, but mermaid diagrams, ics calendar blocks and ⟦ ⟧ question marks don't: don't use them. The app's tools (mail, tasks and others) aren't available here.`;
  if (memoryDir) prompt += `\n\n# Memory\n\n${formatMemorySection(memoryDir, inventory)}`;
  prompt += `\n\n${formatCurrentTimeSection()} (when the conversation started)`;

  const promptFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "expert-session-")), `${id}.md`);
  fs.writeFileSync(promptFile, prompt);
  return { args: ["--system-prompt-file", promptFile, ...common], cwd: CLI_CWD, name, resumed: false, note: null };
}

function settingsModel(appDir: string): string | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(appDir, ".settings.json"), "utf-8")).expertModel || null;
  } catch {
    return null;
  }
}
