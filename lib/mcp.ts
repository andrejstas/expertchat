import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR, DB_DUMP_PATH, DB_PATH, EXPERTS_DIR, MEMORY_DIR, PROPOSALS_DIR, SHARED_RULES_PATH } from "./dataDir";

// Same format as Claude Code's .mcp.json: { "mcpServers": { "<name>": { ... } } }.
export const MCP_CONFIG_FILE = path.join(DATA_DIR, "mcp.json");

// Servers that ship with the app. An expert lists them in `tools:`, except those in
// ALWAYS_ON, which every expert gets.
const BUILTIN_SERVERS: Record<string, () => ServerConfig> = {
  db: () => ({
    command: process.execPath,
    // --no-warnings: node:sqlite and type stripping print ExperimentalWarnings.
    args: ["--no-warnings", path.join(process.cwd(), "mcp", "db", "server.ts")],
    env: {
      EXPERT_CHAT_DB_PATH: DB_PATH,
      EXPERT_CHAT_DB_DUMP_PATH: DB_DUMP_PATH,
    },
  }),
  mail: () => ({
    command: process.execPath,
    args: ["--no-warnings", path.join(process.cwd(), "mcp", "mail", "server.ts")],
    env: {
      EXPERT_CHAT_DB_PATH: DB_PATH,
      EXPERT_CHAT_DB_DUMP_PATH: DB_DUMP_PATH,
      EXPERT_CHAT_EXPERTS_DIR: EXPERTS_DIR,
    },
  }),
  tasks: () => ({
    command: process.execPath,
    args: ["--no-warnings", path.join(process.cwd(), "mcp", "tasks", "server.ts")],
    env: {
      EXPERT_CHAT_DB_PATH: DB_PATH,
      EXPERT_CHAT_DB_DUMP_PATH: DB_DUMP_PATH,
    },
  }),
  experts: () => ({
    command: process.execPath,
    args: ["--no-warnings", path.join(process.cwd(), "mcp", "experts", "server.ts")],
    env: {
      EXPERT_CHAT_EXPERTS_DIR: EXPERTS_DIR,
      EXPERT_CHAT_MEMORY_DIR: MEMORY_DIR,
      EXPERT_CHAT_MCP_CONFIG: MCP_CONFIG_FILE,
      EXPERT_CHAT_SHARED_RULES: SHARED_RULES_PATH,
      EXPERT_CHAT_PROPOSALS_DIR: PROPOSALS_DIR,
    },
  }),
};

const ALWAYS_ON = ["mail", "tasks"];

type ServerConfig = Record<string, unknown> & { type?: string; env?: Record<string, string> };

export interface McpConfig {
  mcpServers: Record<string, ServerConfig>;
}

export interface ExpertMcp {
  config: McpConfig | null;
  // Changes whenever the expert's tool servers change; part of the chat session
  // fingerprint, because resuming a CLI session after a tool was removed makes
  // the model return an empty reply.
  key: string;
  // Names in the expert's `tools:` that data/mcp.json doesn't define.
  missing: string[];
}

async function loadRegistry(): Promise<Record<string, ServerConfig>> {
  let raw: string;
  try {
    raw = await fs.readFile(MCP_CONFIG_FILE, "utf-8");
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${MCP_CONFIG_FILE} is not valid JSON: ${(e as Error).message}`);
  }
  const servers = (parsed as { mcpServers?: unknown })?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error(`${MCP_CONFIG_FILE} must look like {"mcpServers": {"<name>": {...}}}`);
  }
  return servers as Record<string, ServerConfig>;
}

// What an expert's `tools:` can list (built-in servers and data/mcp.json), and the ones every expert gets.
export async function toolChoices(): Promise<{ optional: string[]; alwaysOn: string[] }> {
  const registry = await loadRegistry();
  const optional = [...new Set([...Object.keys(BUILTIN_SERVERS), ...Object.keys(registry)])]
    .filter((name) => !ALWAYS_ON.includes(name));
  return { optional, alwaysOn: ALWAYS_ON };
}

export async function mcpForExpert(expertId: string, toolNames: string[]): Promise<ExpertMcp> {
  const names = [...new Set([...ALWAYS_ON, ...toolNames])];
  const registry = await loadRegistry();
  const servers: Record<string, ServerConfig> = {};
  const missing: string[] = [];
  for (const name of names) {
    if (BUILTIN_SERVERS[name] && registry[name]) {
      console.warn(`[mcp] "${name}" is built in; the entry in ${MCP_CONFIG_FILE} is ignored`);
    }
    const server = BUILTIN_SERVERS[name]?.() ?? registry[name];
    if (!server || typeof server !== "object") {
      missing.push(name);
      continue;
    }
    const isStdio = server.type === undefined || server.type === "stdio";
    servers[name] = isStdio
      ? { ...server, env: { ...(server.env ?? {}), EXPERT_CHAT_EXPERT_ID: expertId } }
      : server;
  }
  if (Object.keys(servers).length === 0) return { config: null, key: "", missing };
  const config = { mcpServers: servers };
  const key = crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex");
  return { config, key, missing };
}
