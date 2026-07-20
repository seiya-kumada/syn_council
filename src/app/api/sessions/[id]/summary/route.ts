import { NextResponse } from "next/server";
import { regenerateSummary } from "@/lib/orchestrator";

export const runtime = "nodejs";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    return NextResponse.json(await regenerateSummary(id));
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "要約を生成できませんでした。" }, { status: 400 });
  }
}
