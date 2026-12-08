import { NextRequest, NextResponse } from "next/server";
import { isValidExpertId } from "@/lib/expertId";
import { listTables } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const expertId = req.nextUrl.searchParams.get("expertId");
  if (!isValidExpertId(expertId)) return NextResponse.json({ error: "valid expertId required" }, { status: 400 });
  return NextResponse.json({ tables: listTables(expertId) });
}
