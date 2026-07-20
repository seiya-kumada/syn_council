import { NextResponse } from "next/server";
import { deleteSession, getSession } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = getSession(id, true);
  return session
    ? NextResponse.json({ session })
    : NextResponse.json({ error: "セッションが見つかりません。" }, { status: 404 });
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    return deleteSession(id)
      ? NextResponse.json({ deleted: true })
      : NextResponse.json({ error: "セッションが見つかりません。" }, { status: 404 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "削除できませんでした。" }, { status: 409 });
  }
}
