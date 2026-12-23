import { isValidChatId } from "@/lib/chats";
import { isValidExpertId } from "@/lib/expertId";
import { getRemoteSession, startRemoteSession, stopRemoteSession } from "@/lib/remoteSessions";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ?expertId=&chatId= (chatId left out: the expert's new chat)
function target(req: NextRequest): { expertId: string; chatId: string | null } | NextResponse {
  const expertId = req.nextUrl.searchParams.get("expertId");
  const chatId = req.nextUrl.searchParams.get("chatId");
  if (!isValidExpertId(expertId)) return NextResponse.json({ error: "invalid expertId" }, { status: 400 });
  if (chatId !== null && !isValidChatId(chatId)) return NextResponse.json({ error: "invalid chatId" }, { status: 400 });
  return { expertId, chatId };
}

export async function GET(req: NextRequest) {
  const t = target(req);
  if (t instanceof NextResponse) return t;
  return NextResponse.json({ session: await getRemoteSession(t.expertId, t.chatId) });
}

export async function POST(req: NextRequest) {
  const t = target(req);
  if (t instanceof NextResponse) return t;
  try {
    const { note, ...session } = await startRemoteSession(t.expertId, t.chatId);
    return NextResponse.json({ session, note });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  const t = target(req);
  if (t instanceof NextResponse) return t;
  await stopRemoteSession(t.expertId, t.chatId);
  return NextResponse.json({ ok: true });
}
