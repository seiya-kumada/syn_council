import { prepareRetry } from "@/lib/db";

export const runtime = "nodejs";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  try {
    return Response.json({ session: prepareRetry(id) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "途中から再開できませんでした。";
    const status = /見つかりません/.test(message) ? 404 : 409;
    return Response.json({ error: message }, { status });
  }
}
