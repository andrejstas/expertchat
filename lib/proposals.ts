import path from "node:path";
import { listExperts } from "./experts";
import { isValidExpertId } from "./expertId";
import { EXPERTS_DIR, PROPOSALS_DIR, SHARED_RULES_PATH } from "./dataDir";
import { diffSnapshots } from "./memoryDiff";
import {
  decide,
  fileApplier,
  listProposals,
  readProposal,
  saveProposal,
  type Applier,
  type Decision,
  type FilePayload,
  type Proposal,
} from "../mcp/proposals/store.ts";
import type { ExpertConfig, FileChange } from "./types";

export interface ProposalView {
  id: string;
  kind: string;
  title: string;
  status: Proposal["status"];
  outdated: boolean;
  /** The app can't carry out this kind. */
  unsupported: boolean;
  fingerprint: string;
  /** For "file": the change to the file. */
  change?: FileChange;
  /** For other kinds: the payload's fields, as the tool stored them. */
  details?: { label: string; value: string }[];
}

// The kind "file" is written only where the experts tool may propose: another expert's file,
// another expert's editable/ memory, or the shared rules. Checked here again, so a proposal
// naming anything else is never written.
function fileAllowed(experts: ExpertConfig[]) {
  return ({ expert, title, payload }: Proposal<FilePayload>) => {
    const file = path.resolve(payload.file);
    if (file === path.resolve(SHARED_RULES_PATH)) return title === "shared.md";
    if (path.dirname(file) === path.resolve(EXPERTS_DIR)) {
      const id = path.basename(file, ".md");
      return isValidExpertId(id) && id !== expert && title === `experts/${id}.md` && experts.some((e) => e.id === id);
    }
    const name = path.basename(file);
    const owner = experts.find((e) => e.memoryDir && path.join(path.resolve(e.memoryDir), "editable", name) === file);
    return !!owner && owner.id !== expert && /^[a-z0-9][a-z0-9._-]*\.md$/.test(name) && title === `memory/${owner.id}/editable/${name}`;
  };
}

// One applier per kind of proposal. A tool that proposes a new kind adds its applier here.
async function appliers(): Promise<Record<string, Applier<any>>> {
  const experts = await listExperts().catch(() => []);
  return { file: fileApplier(fileAllowed(experts)) };
}

export async function viewProposals(ids: string[]): Promise<ProposalView[]> {
  const known = await appliers();
  return ids.flatMap((id) => {
    const p = readProposal(PROPOSALS_DIR, id);
    if (!p) return [];
    const applier = known[p.kind];
    const view: ProposalView = {
      id: p.id,
      kind: p.kind,
      title: p.title,
      status: p.status,
      outdated: p.status === "pending" && !!applier && applier.outdated(p),
      unsupported: !applier,
      fingerprint: p.fingerprint,
    };
    if (p.kind === "file") {
      const { before, after } = p.payload as FilePayload;
      view.change = diffSnapshots(new Map(before === null ? [] : [[p.title, before]]), new Map([[p.title, after]]))[0];
    } else if (p.payload && typeof p.payload === "object") {
      view.details = Object.entries(p.payload as Record<string, unknown>).map(([label, value]) => ({
        label,
        value: typeof value === "string" ? value : JSON.stringify(value),
      }));
    }
    return [view];
  });
}

export async function decideProposals(items: { id: string; fingerprint: string }[], approve: boolean): Promise<Decision> {
  return decide(PROPOSALS_DIR, items, approve, await appliers());
}

// Proposals a tool returned in this reply: only this expert's own, each attached to the chat
// so the decision is reported back there.
export function claimProposals(ids: string[], expertId: string, chatId: string | null): string[] {
  return ids.filter((id) => {
    const p = readProposal(PROPOSALS_DIR, id);
    if (!p || p.expert !== expertId) return false;
    if (chatId && !p.chatId) saveProposal(PROPOSALS_DIR, { ...p, chatId });
    return true;
  });
}

export function decisionsToReport(chatId: string): Proposal[] {
  return listProposals(PROPOSALS_DIR)
    .filter((p) => p.chatId === chatId && p.status !== "pending" && !p.reportedAt)
    .sort((a, b) => (a.decidedAt ?? "").localeCompare(b.decidedAt ?? ""));
}

export function markReported(ids: string[]) {
  const now = new Date().toISOString();
  for (const id of ids) {
    const p = readProposal(PROPOSALS_DIR, id);
    if (p) saveProposal(PROPOSALS_DIR, { ...p, reportedAt: now });
  }
}

export function formatDecisions(decided: Proposal[]): string {
  const lines = decided.map(
    (p) => `- ${p.title} (proposal ${p.id}): ${p.status === "applied" ? "approved and carried out" : "rejected"}`,
  );
  return `# The user's decisions on your proposals\n\n${lines.join("\n")}`;
}
