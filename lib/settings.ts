import fs from "node:fs/promises";
import path from "node:path";
import { DEFAULT_EXPERT_MODEL, isValidModelId } from "./models";

const SETTINGS_FILE = path.join(process.cwd(), ".settings.json");

export interface AppSettings {
  expertModel: string;
  /** Play a soft chime when an expert with `chime: true` finishes a reply. */
  chime: boolean;
}

export async function getSettings(): Promise<AppSettings> {
  let data: any = {};
  try {
    data = JSON.parse(await fs.readFile(SETTINGS_FILE, "utf-8"));
  } catch {}
  return {
    expertModel: isValidModelId(data.expertModel) ? data.expertModel : DEFAULT_EXPERT_MODEL,
    chime: typeof data.chime === "boolean" ? data.chime : true,
  };
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const next = { ...(await getSettings()), ...patch };
  await fs.writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2) + "\n", "utf-8");
  return next;
}
