import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { createSession, getLastConfig, listSessions } from "@/lib/db";
import { normalizeSessionConfig } from "@/lib/debate";

export const runtime = "nodejs";

export async function GET() {
  return NextResponse.json({ sessions: listSessions(), lastConfig: getLastConfig() });
}

export async function POST(request: Request) {
  try {
    const config = normalizeSessionConfig(await request.json());
    const session = createSession(randomUUID(), config);
    return NextResponse.json({ session }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "セッションを作成できませんでした。" }, { status: 400 });
  }
}
