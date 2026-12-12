import { NextRequest, NextResponse } from "next/server";
import { TaskError, addUserTask, deleteUserTask, tasksForView, updateUserTask } from "@/lib/tasks";

export const dynamic = "force-dynamic";

function fail(e: unknown) {
  if (!(e instanceof TaskError)) throw e;
  return NextResponse.json({ error: e.message }, { status: 400 });
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export async function GET() {
  return NextResponse.json({ tasks: await tasksForView() });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!isObject(body)) return NextResponse.json({ error: "body must be { title, ... }" }, { status: 400 });
  try {
    return NextResponse.json({ task: await addUserTask(body) });
  } catch (e) {
    return fail(e);
  }
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!isObject(body) || !Number.isInteger(body.id) || !isObject(body.values)) {
    return NextResponse.json({ error: "body must be { id: number, values: { ... } }" }, { status: 400 });
  }
  try {
    return NextResponse.json({ task: await updateUserTask(body.id as number, body.values) });
  } catch (e) {
    return fail(e);
  }
}

export async function DELETE(req: NextRequest) {
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "id required" }, { status: 400 });
  if (!deleteUserTask(id)) return NextResponse.json({ error: `No task ${id}.` }, { status: 404 });
  return NextResponse.json({ ok: true });
}
