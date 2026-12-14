import { setChatArchived } from "@/lib/chats";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest) {
  const expertId = req.nextUrl.searchParams.get("expertId");
  const id = req.nextUrl.searchParams.get("id");
  if (!expertId || !id) return NextResponse.json({ error: "expertId and id required" }, { status: 400 });
  const body = (await req.json()) as { archived?: unknown };
  if (typeof body.archived !== "boolean") {
    return NextResponse.json({ error: "archived must be true or false" }, { status: 400 });
  }
  try {
    await setChatArchived(expertId, id, body.archived);
  } catch {
    return NextResponse.json({ error: "chat not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
