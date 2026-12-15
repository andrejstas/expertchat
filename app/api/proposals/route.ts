import { NextRequest, NextResponse } from "next/server";
import { decideProposals, viewProposals } from "@/lib/proposals";
import { PROPOSAL_ID } from "@/mcp/proposals/store";

export const dynamic = "force-dynamic";

// GET ?ids=a,b: the proposals of one reply, with the diff the user approves.
export async function GET(req: NextRequest) {
  const ids = (req.nextUrl.searchParams.get("ids") ?? "").split(",").filter((id) => PROPOSAL_ID.test(id));
  return NextResponse.json({ proposals: await viewProposals(ids) });
}

// POST { action: "approve" | "reject", items: [{ id, fingerprint }] }: all of them or none.
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { action?: string; items?: unknown } | null;
  const items = Array.isArray(body?.items)
    ? body.items.filter(
        (i): i is { id: string; fingerprint: string } =>
          !!i && typeof i.id === "string" && PROPOSAL_ID.test(i.id) && typeof i.fingerprint === "string",
      )
    : [];
  if ((body?.action !== "approve" && body?.action !== "reject") || items.length === 0 || items.length !== (body?.items as unknown[]).length) {
    return NextResponse.json({ error: "action and items required" }, { status: 400 });
  }
  const result = await decideProposals(items, body.action === "approve");
  if (!result.ok) return NextResponse.json({ error: result.error, outdated: result.outdated ?? [] }, { status: 409 });
  return NextResponse.json({ ok: true });
}
