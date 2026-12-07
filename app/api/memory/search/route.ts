import { loadExpert, searchMemory } from "@/lib/experts";
import { isValidExpertId } from "@/lib/expertId";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const expertId = req.nextUrl.searchParams.get("expertId");
  if (!expertId || !isValidExpertId(expertId)) {
    return NextResponse.json({ error: "valid expertId required" }, { status: 400 });
  }
  const q = req.nextUrl.searchParams.get("q") ?? "";

  const expert = await loadExpert(expertId);
  return NextResponse.json({ hits: await searchMemory(expert.memoryDir, q) });
}
