import { appendMessage } from "@/lib/chats";
import { PROPOSAL_ID } from "@/mcp/proposals/store";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const expertId = req.nextUrl.searchParams.get("expertId");
  const id = req.nextUrl.searchParams.get("id");
  if (!expertId || !id) return NextResponse.json({ error: "expertId and id required" }, { status: 400 });
  const body = (await req.json()) as {
    role: "user" | "assistant";
    content: string;
    attachments?: any[];
    changes?: any[];
    mail?: any[];
    tasks?: any[];
    proposals?: unknown[];
  };
  if (!body.role || typeof body.content !== "string") {
    return NextResponse.json({ error: "role and content required" }, { status: 400 });
  }
  await appendMessage(expertId, id, {
    role: body.role,
    content: body.content,
    attachments: Array.isArray(body.attachments) ? body.attachments : undefined,
    changes: body.role === "assistant" && Array.isArray(body.changes) ? body.changes : undefined,
    mail: body.role === "assistant" && Array.isArray(body.mail) ? body.mail : undefined,
    tasks: body.role === "assistant" && Array.isArray(body.tasks) ? body.tasks : undefined,
    proposals:
      body.role === "assistant" && Array.isArray(body.proposals)
        ? body.proposals.filter((id): id is string => typeof id === "string" && PROPOSAL_ID.test(id))
        : undefined,
  });
  return NextResponse.json({ ok: true });
}
