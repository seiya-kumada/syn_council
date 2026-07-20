import { getSession, startSession } from "@/lib/db";
import { runDebate } from "@/lib/orchestrator";
import { getRunRegistry } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = getSession(id);
  if (!session) return Response.json({ error: "セッションが見つかりません。" }, { status: 404 });
  if (!startSession(id)) {
    return Response.json({ error: "このセッションは開始できません。" }, { status: 409 });
  }

  const registry = getRunRegistry();
  const abortController = new AbortController();
  registry.set(id, abortController);
  const encoder = new TextEncoder();
  let streamOpen = true;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: unknown) => {
        if (!streamOpen) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          streamOpen = false;
        }
      };
      void runDebate(id, abortController.signal, emit)
        .catch((error) => emit({ type: "error", message: error instanceof Error ? error.message : "実行に失敗しました。" }))
        .finally(() => {
          registry.delete(id);
          if (streamOpen) controller.close();
        });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
