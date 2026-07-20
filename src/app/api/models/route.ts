import { NextResponse } from "next/server";
import { fetchModels, OpenRouterError } from "@/lib/openrouter";

export const runtime = "nodejs";

export async function GET() {
  try {
    return NextResponse.json({ models: await fetchModels() });
  } catch (error) {
    const message = error instanceof Error ? error.message : "モデル一覧を取得できませんでした。";
    const status = error instanceof OpenRouterError && error.status === 401 ? 401 : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
