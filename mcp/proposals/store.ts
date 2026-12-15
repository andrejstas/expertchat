// Proposals: actions a tool prepares but doesn't carry out. The app shows the proposals of a
// reply as one card and carries them out only when the user approves; the fingerprint binds
// that approval to exactly what the card showed. A proposal has a kind and a payload; the app
// carries out each kind with its own Applier (the built-in kind "file" is below). A tool
// returns {"proposal": "<id>"} from its tool call, and the chat route picks that up whichever
// tool it was. Shared by tool servers and the app; self-contained (relative .ts imports): Node
// runs it directly.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface Proposal<P = unknown> {
  id: string;
  createdAt: string;
  /** The expert whose reply made it. */
  expert: string;
  kind: string;
  /** Short line for the card, e.g. the file or what is sent where. */
  title: string;
  payload: P;
  fingerprint: string;
  status: "pending" | "applied" | "rejected";
  decidedAt?: string;
  /** Set by the app: the chat whose reply made it, and when the expert was told the decision. */
  chatId?: string;
  reportedAt?: string;
}

export interface Applier<P = unknown> {
  /** May the proposing expert have this done at all? Checked again before carrying it out. */
  allowed(p: Proposal<P>): boolean;
  /** Can't be carried out as shown any more (e.g. the file changed meanwhile). */
  outdated(p: Proposal<P>): boolean;
  apply(p: Proposal<P>): void;
}

export const PROPOSAL_ID = /^p-[a-z0-9]{6,32}$/;

const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

export function fingerprintOf(p: Pick<Proposal, "kind" | "title" | "payload">): string {
  return sha256(JSON.stringify([p.kind, p.title, p.payload]));
}

export function writeAtomic(file: string, text: string) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  fs.writeFileSync(tmp, text, "utf-8");
  fs.renameSync(tmp, file);
}

export function readProposal(dir: string, id: string): Proposal | null {
  if (!PROPOSAL_ID.test(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), "utf-8")) as Proposal;
  } catch {
    return null;
  }
}

export function saveProposal(dir: string, p: Proposal) {
  fs.mkdirSync(dir, { recursive: true });
  writeAtomic(path.join(dir, `${p.id}.json`), JSON.stringify(p, null, 2));
}

export function listProposals(dir: string): Proposal[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".json"))
    .map((n) => readProposal(dir, n.slice(0, -5)))
    .filter((p): p is Proposal => p !== null);
}

export function newProposal<P>(fields: { expert: string; kind: string; title: string; payload: P; id?: string }): Proposal<P> {
  return {
    id: fields.id ?? `p-${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`,
    createdAt: new Date().toISOString(),
    expert: fields.expert,
    kind: fields.kind,
    title: fields.title,
    payload: fields.payload,
    fingerprint: fingerprintOf(fields),
    status: "pending",
  };
}

export type Decision =
  | { ok: true; proposals: Proposal[] }
  | { ok: false; error: string; outdated?: string[] };

// Every proposal or none: each must still be pending, carry the fingerprint the user saw, have
// an applier, be allowed, and (to approve) not be outdated. Only then are they carried out.
export function decide(
  dir: string,
  items: { id: string; fingerprint: string }[],
  approve: boolean,
  appliers: Record<string, Applier<any>>,
): Decision {
  if (items.length === 0) return { ok: false, error: "No proposals given." };
  const proposals: Proposal[] = [];
  for (const item of items) {
    const p = readProposal(dir, item.id);
    if (!p) return { ok: false, error: `No proposal ${item.id}.` };
    if (p.fingerprint !== item.fingerprint || fingerprintOf(p) !== p.fingerprint) {
      return { ok: false, error: `Proposal ${p.id} isn't the one shown.` };
    }
    if (p.status !== "pending") return { ok: false, error: `Proposal ${p.id} was already ${p.status}.` };
    if (approve) {
      const applier = appliers[p.kind];
      if (!applier) return { ok: false, error: `Proposal ${p.id}: the app can't carry out "${p.kind}".` };
      if (!applier.allowed(p)) return { ok: false, error: `Proposal ${p.id} isn't allowed.` };
    }
    proposals.push(p);
  }
  if (approve) {
    const outdated = proposals.filter((p) => appliers[p.kind].outdated(p)).map((p) => p.id);
    if (outdated.length) return { ok: false, error: "Something changed since it was proposed.", outdated };
    if (proposals.some((p, i) => proposals.findIndex((q) => q.kind === p.kind && sameTarget(q, p)) !== i)) {
      return { ok: false, error: "Two proposals change the same thing." };
    }
    for (const p of proposals) appliers[p.kind].apply(p);
  }
  const now = new Date().toISOString();
  for (const p of proposals) {
    p.status = approve ? "applied" : "rejected";
    p.decidedAt = now;
    saveProposal(dir, p);
  }
  return { ok: true, proposals };
}

const sameTarget = (a: Proposal, b: Proposal) =>
  a.kind === "file" && path.resolve((a.payload as FilePayload).file) === path.resolve((b.payload as FilePayload).file);

// Built-in kind "file": write a text file. base is the sha256 of the file when proposed (null:
// it didn't exist and must not exist), so a file changed meanwhile isn't overwritten.
export interface FilePayload {
  file: string;
  base: string | null;
  before: string | null;
  after: string;
}

export function fileHash(file: string): string | null {
  try {
    return sha256(fs.readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}

export function filePayload(file: string, before: string | null, after: string): FilePayload {
  return { file, base: before === null ? null : sha256(before), before, after };
}

export function fileApplier(allowed: (p: Proposal<FilePayload>) => boolean): Applier<FilePayload> {
  return {
    allowed,
    outdated: (p) => fileHash(p.payload.file) !== p.payload.base,
    apply: ({ payload }) => {
      if (payload.base === null) {
        fs.mkdirSync(path.dirname(payload.file), { recursive: true });
        fs.writeFileSync(payload.file, payload.after, { encoding: "utf-8", flag: "wx" });
      } else {
        writeAtomic(payload.file, payload.after);
      }
    },
  };
}
