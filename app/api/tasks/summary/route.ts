import { NextRequest, NextResponse } from "next/server";
import { dueCount } from "@/lib/tasks";

export const dynamic = "force-dynamic";

// ?today=YYYY-MM-DD from the browser: open tasks due by then (overdue + today).
export async function GET(req: NextRequest) {
  const today = req.nextUrl.searchParams.get("today") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return NextResponse.json({ error: "today=YYYY-MM-DD required" }, { status: 400 });
  return NextResponse.json({ due: dueCount(today) });
}
