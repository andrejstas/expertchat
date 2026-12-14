import { setChatEffort, EFFORT_VALUES, type Effort } from "@/lib/chats";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest) {
  const expertId = req.nextUrl.searchParams.get("expertId");
  const id = req.nextUrl.searchParams.get("id");
  if (!expertId || !id) {
    return NextResponse.json({ error: "expertId and id required" }, { status: 400 });
  }
  const body = (await req.json()) as { effort?: string };
  if (!body.effort || !EFFORT_VALUES.includes(body.effort as Effort)) {
    return NextResponse.json(
      { error: `effort must be one of: ${EFFORT_VALUES.join(", ")}` },
      { status: 400 },
    );
  }
  await setChatEffort(expertId, id, body.effort as Effort);
  return NextResponse.json({ ok: true });
}
