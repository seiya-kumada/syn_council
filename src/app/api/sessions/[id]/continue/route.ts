import { prepareContinuation } from "@/lib/db";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    const body = await request.json() as { direction?: unknown };
    const direction = typeof body.direction === "string" ? body.direction : "";
    const session = prepareContinuation(id, direction);
    return Response.json({ session });
  } catch (error) {
    const message = error instanceof Error ? error.message : "再議論を準備できませんでした。";
    const status = /見つかりません/.test(message) ? 404 : /再開|完了したセッション/.test(message) ? 409 : 400;
    return Response.json({ error: message }, { status });
  }
}
