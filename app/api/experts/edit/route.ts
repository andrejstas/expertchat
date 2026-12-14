import { ExpertConflictError, readExpertForEdit, updateExpert, type EditableExpert } from "@/lib/experts";
import { toolChoices } from "@/lib/mcp";
import { isValidExpertId } from "@/lib/expertId";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (!isValidExpertId(id)) return NextResponse.json({ error: "invalid id" }, { status: 400 });
  try {
    const [expert, tools] = await Promise.all([readExpertForEdit(id), toolChoices()]);
    return NextResponse.json({ ...expert, toolChoices: tools });
  } catch (err) {
    const notFound = (err as NodeJS.ErrnoException).code === "ENOENT";
    return NextResponse.json({ error: notFound ? "expert not found" : (err as Error).message }, { status: notFound ? 404 : 500 });
  }
}

export async function PUT(req: NextRequest) {
  const body = (await req.json()) as Partial<EditableExpert> & { id?: string; hash?: string };
  if (!isValidExpertId(body.id)) return NextResponse.json({ error: "invalid id" }, { status: 400 });
  if (typeof body.hash !== "string") return NextResponse.json({ error: "hash required" }, { status: 400 });
  const input: EditableExpert = {
    name: String(body.name ?? ""),
    description: String(body.description ?? ""),
    color: typeof body.color === "string" ? body.color : null,
    tools: Array.isArray(body.tools) ? body.tools.map(String) : [],
    systemPrompt: String(body.systemPrompt ?? ""),
  };
  try {
    await updateExpert(body.id, input, body.hash);
  } catch (err) {
    const status = err instanceof ExpertConflictError ? 409 : (err as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 400;
    return NextResponse.json({ error: (err as Error).message }, { status });
  }
  return NextResponse.json({ ok: true });
}
