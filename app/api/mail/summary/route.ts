import { NextRequest, NextResponse } from "next/server";
import { mailSummary } from "@/lib/mailbox";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const since = req.nextUrl.searchParams.get("since");
  const valid = since && !Number.isNaN(Date.parse(since)) ? new Date(since).toISOString() : null;
  return NextResponse.json(mailSummary(valid));
}
