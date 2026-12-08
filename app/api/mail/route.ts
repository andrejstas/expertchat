import { NextRequest, NextResponse } from "next/server";
import { allMessages, deleteMessage } from "@/lib/mailbox";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ messages: await allMessages() });
}

export async function DELETE(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (!deleteMessage(id)) return NextResponse.json({ error: `No message ${id}.` }, { status: 404 });
  return NextResponse.json({ ok: true });
}
