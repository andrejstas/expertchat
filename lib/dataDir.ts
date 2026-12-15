import path from "node:path";

export const DATA_DIR = path.resolve(process.env.EXPERT_CHAT_DATA_DIR || path.join(process.cwd(), "data"));
export const EXPERTS_DIR = path.join(DATA_DIR, "experts");
export const MEMORY_DIR = path.join(DATA_DIR, "memory");
export const DB_PATH = path.join(DATA_DIR, "db.sqlite");
export const DB_DUMP_PATH = path.join(DATA_DIR, "db.sql");
// The user's rules for every expert, added to each system prompt (optional).
export const SHARED_RULES_PATH = path.join(DATA_DIR, "shared.md");
// The experts tool's proposals wait here for the user's decision: local state, like the chats.
export const PROPOSALS_DIR = path.join(process.cwd(), "chats", ".proposals");
