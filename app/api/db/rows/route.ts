import { NextRequest, NextResponse } from "next/server";
import { isValidExpertId } from "@/lib/expertId";
import { DbError, readRows, updateRow } from "@/lib/db";

export const dynamic = "force-dynamic";

function params(req: NextRequest) {
  const expertId = req.nextUrl.searchParams.get("expertId");
  const table = req.nextUrl.searchParams.get("table");
  return isValidExpertId(expertId) && table ? { expertId, table } : null;
}

function fail(e: unknown) {
  const known = e instanceof DbError || (e as { code?: string }).code === "ERR_SQLITE_ERROR";
  if (!known) throw e;
  return NextResponse.json({ error: (e as Error).message }, { status: 400 });
}

export async function GET(req: NextRequest) {
  const p = params(req);
  if (!p) return NextResponse.json({ error: "expertId and table required" }, { status: 400 });
  const offset = Math.max(0, parseInt(req.nextUrl.searchParams.get("offset") ?? "0", 10) || 0);
  try {
    const page = readRows(p.expertId, p.table, offset);
    return page ? NextResponse.json(page) : NextResponse.json({ error: "no database yet" }, { status: 404 });
  } catch (e) {
    return fail(e);
  }
}

export async function PATCH(req: NextRequest) {
  const p = params(req);
  if (!p) return NextResponse.json({ error: "expertId and table required" }, { status: 400 });
  const body = (await req.json().catch(() => null)) as { id?: unknown; values?: unknown } | null;
  const values = body?.values;
  const valid =
    Number.isInteger(body?.id) &&
    values !== null && typeof values === "object" && !Array.isArray(values) &&
    Object.values(values).every((v) => v === null || typeof v === "string");
  if (!valid) return NextResponse.json({ error: "body must be { id: number, values: { column: string | null } }" }, { status: 400 });
  try {
    return NextResponse.json({ row: updateRow(p.expertId, p.table, body!.id as number, values as Record<string, string | null>) });
  } catch (e) {
    return fail(e);
  }
}
