import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { getOpenRouterKey, OpenRouterError, verifyOpenRouterKey } from "@/lib/openrouter";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "設定処理に失敗しました。";
  const status = error instanceof OpenRouterError && error.status && error.status < 500 ? error.status : 500;
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: NextRequest) {
  const key = getOpenRouterKey();
  if (!key) return NextResponse.json({ configured: false });
  if (request.nextUrl.searchParams.get("verify") !== "1") {
    return NextResponse.json({ configured: true });
  }
  try {
    const keyInfo = await verifyOpenRouterKey(key);
    return NextResponse.json({ configured: true, verified: true, keyInfo });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { apiKey?: unknown };
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (!apiKey || apiKey.includes("\n") || apiKey.includes("\r")) {
      return NextResponse.json({ error: "有効なAPIキーを入力してください。" }, { status: 400 });
    }
    const keyInfo = await verifyOpenRouterKey(apiKey);
    const envPath = join(process.cwd(), ".env.local");
    let existing = "";
    try {
      existing = await readFile(envPath, "utf8");
    } catch {
      // 初回はファイルが存在しない。
    }
    const line = `OPENROUTER_API_KEY=${apiKey}`;
    const next = /^OPENROUTER_API_KEY=.*$/m.test(existing)
      ? existing.replace(/^OPENROUTER_API_KEY=.*$/m, line)
      : `${existing.trimEnd()}${existing.trim() ? "\n" : ""}${line}\n`;
    await writeFile(envPath, next, { encoding: "utf8", mode: 0o600 });
    process.env.OPENROUTER_API_KEY = apiKey;
    return NextResponse.json({ configured: true, verified: true, keyInfo });
  } catch (error) {
    return errorResponse(error);
  }
}
