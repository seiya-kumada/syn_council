import { NextResponse } from "next/server";
import { requestStop } from "@/lib/db";
import { getRunRegistry } from "@/lib/runtime";

export const runtime = "nodejs";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const changed = requestStop(id);
  getRunRegistry().get(id)?.abort();
  return changed
    ? NextResponse.json({ stopRequested: true })
    : NextResponse.json({ error: "実行中のセッションが見つかりません。" }, { status: 409 });
}
