import "server-only";

import type { Citation, OpenRouterModel, Usage } from "./types";
import { completionChoiceFrom } from "./openrouter-payload";

const API_BASE = "https://openrouter.ai/api/v1";
const REQUEST_TIMEOUT_MS = 120_000;
export const WEB_SEARCH_COST_USD = 0.005;
let modelsCache: { expiresAt: number; value: OpenRouterModel[] } | null = null;

export class OpenRouterError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code: "api" | "connection" | "timeout" | "aborted" = "api",
    public readonly attempts = 1,
  ) {
    super(message);
  }
}

export function getOpenRouterKey() {
  return process.env.OPENROUTER_API_KEY?.trim() ?? "";
}

function headers(apiKey = getOpenRouterKey()) {
  if (!apiKey) throw new OpenRouterError("OpenRouter APIキーが設定されていません。", 401);
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    "HTTP-Referer": "http://127.0.0.1:3000",
    "X-OpenRouter-Title": "SynCouncil",
  };
}

function usageFrom(value: unknown, forcedWebSearchRequests?: number): Usage {
  const usage = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const rawServerToolUse = usage.server_tool_use ?? usage.server_tool_use_details;
  const serverToolUse = rawServerToolUse && typeof rawServerToolUse === "object"
    ? rawServerToolUse as Record<string, unknown>
    : {};
  const reportedWebSearchRequests = Number(serverToolUse.web_search_requests) || 0;
  const webSearchRequests = forcedWebSearchRequests ?? reportedWebSearchRequests;
  return {
    promptTokens: Number(usage.prompt_tokens ?? usage.input_tokens) || 0,
    completionTokens: Number(usage.completion_tokens ?? usage.output_tokens) || 0,
    totalTokens: Number(usage.total_tokens) || 0,
    costUsd: Number(usage.cost) || 0,
    webSearchRequests,
    webSearchCostUsd: webSearchRequests * WEB_SEARCH_COST_USD,
  };
}

function citationsFrom(value: unknown): Citation[] {
  if (!Array.isArray(value)) return [];
  const citations: Citation[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const annotation = item as Record<string, unknown>;
    const nested = annotation.url_citation && typeof annotation.url_citation === "object"
      ? annotation.url_citation as Record<string, unknown>
      : annotation;
    const url = typeof nested.url === "string" ? nested.url : "";
    if (!/^https?:\/\//i.test(url)) continue;
    let fallback = url;
    try { fallback = new URL(url).hostname; } catch { /* URL文字列を使用 */ }
    citations.push({
      url,
      title: typeof nested.title === "string" && nested.title.trim() ? nested.title.trim() : fallback,
    });
  }
  return citations;
}

function uniqueCitations(items: Citation[]) {
  return [...new Map(items.map((item) => [item.url, item])).values()];
}

async function parseError(response: Response) {
  const text = await response.text();
  try {
    const body = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    if (typeof body.error === "string") return body.error;
    return body.error?.message || body.message || `OpenRouter APIエラー (${response.status})`;
  } catch {
    return text.slice(0, 500) || `OpenRouter APIエラー (${response.status})`;
  }
}

function combinedSignal(external?: AbortSignal) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return external ? AbortSignal.any([external, timeout]) : timeout;
}

function asOpenRouterError(error: unknown, external?: AbortSignal) {
  if (external?.aborted) return new OpenRouterError("ユーザーが通信を中断しました。", undefined, "aborted");
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new OpenRouterError("OpenRouter APIが120秒以内に応答しませんでした。", undefined, "timeout");
  }
  if (error instanceof OpenRouterError) return error;
  const message = error instanceof Error ? error.message : "OpenRouter APIとの通信に失敗しました。";
  if (/terminated|fetch failed|socket|econnreset|network|other side closed|connection/i.test(message)) {
    return new OpenRouterError(message, undefined, "connection");
  }
  return new OpenRouterError(message, undefined, "connection");
}

function normalizeFetchError(error: unknown, external?: AbortSignal): never {
  throw asOpenRouterError(error, external);
}

async function retryDelay(attempt: number, signal?: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 500 * 2 ** attempt);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new OpenRouterError("ユーザーが通信を中断しました。", undefined, "aborted"));
    }, { once: true });
  });
}

export async function verifyOpenRouterKey(apiKey: string) {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/key`, {
      headers: headers(apiKey),
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
  } catch (error) {
    normalizeFetchError(error);
  }
  if (!response.ok) throw new OpenRouterError(await parseError(response), response.status);
  const body = await response.json() as { data?: Record<string, unknown> };
  const data = body.data ?? {};
  return {
    label: typeof data.label === "string" ? data.label : "設定済みキー",
    limit: typeof data.limit === "number" ? data.limit : null,
    limitRemaining: typeof data.limit_remaining === "number" ? data.limit_remaining : null,
    usage: typeof data.usage === "number" ? data.usage : null,
    isFreeTier: Boolean(data.is_free_tier),
  };
}

export async function fetchModels(): Promise<OpenRouterModel[]> {
  if (modelsCache && modelsCache.expiresAt > Date.now()) return modelsCache.value;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/models`, {
      headers: headers(),
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
  } catch (error) {
    normalizeFetchError(error);
  }
  if (!response.ok) throw new OpenRouterError(await parseError(response), response.status);
  const body = await response.json() as { data?: Array<Record<string, unknown>> };
  const models = (body.data ?? []).map((model) => {
    const pricing = model.pricing && typeof model.pricing === "object"
      ? model.pricing as Record<string, unknown>
      : {};
    return {
      id: String(model.id ?? ""),
      name: String(model.name ?? model.id ?? ""),
      contextLength: typeof model.context_length === "number" ? model.context_length : null,
      promptPrice: typeof pricing.prompt === "string" ? pricing.prompt : null,
      completionPrice: typeof pricing.completion === "string" ? pricing.completion : null,
      webSearchPrice: typeof pricing.web_search === "string" ? pricing.web_search : null,
      supportedParameters: Array.isArray(model.supported_parameters)
        ? model.supported_parameters.map(String)
        : [],
    };
  }).filter((model) => model.id);
  modelsCache = { value: models, expiresAt: Date.now() + 5 * 60_000 };
  return models;
}

interface ChatInput {
  model: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  maxTokens: number;
  signal?: AbortSignal;
  jsonMode?: boolean;
  webSearch?: { remainingRequests: number };
  reasoning?: { effort: "low" | "minimal"; exclude: boolean };
  strictMaxTokens?: boolean;
}

interface ChatResult {
  content: string;
  usage: Usage;
  generationId: string | null;
  finishReason: string | null;
  nativeFinishReason: string | null;
  citations: Citation[];
  empty: boolean;
}

function mergeUsage(left: Usage, right: Usage): Usage {
  return {
    promptTokens: left.promptTokens + right.promptTokens,
    completionTokens: left.completionTokens + right.completionTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    costUsd: left.costUsd + right.costUsd,
    webSearchRequests: left.webSearchRequests + right.webSearchRequests,
    webSearchCostUsd: left.webSearchCostUsd + right.webSearchCostUsd,
  };
}

const emptyUsage = (): Usage => ({
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  costUsd: 0,
  webSearchRequests: 0,
  webSearchCostUsd: 0,
});

function webSearchPlugin(input: ChatInput) {
  if (!input.webSearch || input.webSearch.remainingRequests <= 0) return {};
  return {
    plugins: [{
      id: "web",
      engine: "exa",
      max_results: 5,
      search_prompt: "次のWeb検索結果を事実確認に使用し、根拠のない断定を避けてください。",
    }],
  };
}

export async function completeChat(input: ChatInput): Promise<ChatResult> {
  let accumulatedUsage = emptyUsage();
  let maxTokens = input.maxTokens;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${API_BASE}/chat/completions`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          model: input.model,
          messages: input.messages,
          max_tokens: maxTokens,
          temperature: 0.4,
          stream: false,
          ...webSearchPlugin(input),
          ...(input.reasoning ? { reasoning: input.reasoning } : {}),
          ...(input.jsonMode ? { response_format: { type: "json_object" } } : {}),
        }),
        signal: combinedSignal(input.signal),
      });
      if (!response.ok) {
        const message = await parseError(response);
        if (!input.webSearch && attempt < 2 && (response.status === 429 || response.status >= 500)) {
          await retryDelay(attempt, input.signal);
          continue;
        }
        throw new OpenRouterError(message, response.status);
      }
      const body = await response.json() as {
        id?: string;
        choices?: unknown;
        usage?: unknown;
      };
      const choice = completionChoiceFrom(body);
      const content = choice.content;
      const currentUsage = usageFrom(body.usage, input.webSearch ? 1 : undefined);
      accumulatedUsage = mergeUsage(accumulatedUsage, currentUsage);
      const citations = citationsFrom(choice.annotations);
      if (!content && !input.webSearch && attempt < (input.strictMaxTokens ? 1 : 2)) {
        if (!input.strictMaxTokens) {
          maxTokens = Math.min(8000, Math.max(maxTokens + 600, maxTokens * 2));
        }
        continue;
      }
      return {
        content,
        usage: accumulatedUsage,
        generationId: body.id ?? response.headers.get("X-Generation-Id"),
        finishReason: choice.finishReason,
        nativeFinishReason: choice.nativeFinishReason,
        citations,
        empty: !content,
      };
    } catch (error) {
      const normalized = asOpenRouterError(error, input.signal);
      if (normalized.status && normalized.status < 500 && normalized.status !== 429) {
        throw new OpenRouterError(normalized.message, normalized.status, normalized.code, attempt + 1);
      }
      const retryConnection = normalized.code === "connection" && attempt < (input.webSearch ? 1 : 2);
      const retryApi = !input.webSearch && normalized.code === "api" && attempt < 2;
      if ((retryConnection || retryApi) && !input.signal?.aborted) {
        await retryDelay(attempt, input.signal);
        continue;
      }
      throw new OpenRouterError(normalized.message, normalized.status, normalized.code, attempt + 1);
    }
  }
  throw new OpenRouterError("OpenRouter APIとの通信に3回失敗しました。", undefined, "connection", 3);
}

export async function streamChat(
  input: ChatInput,
  onDelta: (text: string) => void | Promise<void>,
  streamAttempt = 0,
): Promise<ChatResult> {
  let response: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      response = await fetch(`${API_BASE}/chat/completions`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          model: input.model,
          messages: input.messages,
          max_tokens: input.maxTokens,
          temperature: 0.6,
          stream: true,
          ...webSearchPlugin(input),
          ...(input.reasoning ? { reasoning: input.reasoning } : {}),
        }),
        signal: combinedSignal(input.signal),
      });
      if (response.ok) break;
      const message = await parseError(response);
      if (!input.webSearch && attempt < 2 && (response.status === 429 || response.status >= 500)) {
        await retryDelay(attempt, input.signal);
        response = null;
        continue;
      }
      throw new OpenRouterError(message, response.status);
    } catch (error) {
      const normalized = asOpenRouterError(error, input.signal);
      if (normalized.status && normalized.status < 500 && normalized.status !== 429) {
        throw new OpenRouterError(normalized.message, normalized.status, normalized.code, attempt + 1);
      }
      const retryConnection = normalized.code === "connection" && attempt < (input.webSearch ? 1 : 2);
      const retryApi = !input.webSearch && normalized.code === "api" && attempt < 2;
      if ((retryConnection || retryApi) && !input.signal?.aborted) {
        await retryDelay(attempt, input.signal);
        continue;
      }
      throw new OpenRouterError(normalized.message, normalized.status, normalized.code, attempt + 1);
    }
  }
  if (!response) throw new OpenRouterError("OpenRouter APIとの通信に3回失敗しました。", undefined, "connection", 3);
  if (!response.body) throw new OpenRouterError("OpenRouterからストリームが返されませんでした。");

  const generationId = response.headers.get("X-Generation-Id");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let usage: Usage = {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    webSearchRequests: input.webSearch ? 1 : 0,
    webSearchCostUsd: input.webSearch ? WEB_SEARCH_COST_USD : 0,
  };
  const citations: Citation[] = [];
  let finishReason: string | null = null;
  let nativeFinishReason: string | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      for (const event of events) {
        for (const line of event.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          const chunk = JSON.parse(data) as {
            choices?: Array<{
              delta?: { content?: string; annotations?: unknown };
              message?: { annotations?: unknown };
              finish_reason?: string | null;
              native_finish_reason?: string | null;
            }>;
            usage?: unknown;
          };
          const delta = chunk.choices?.[0]?.delta?.content ?? "";
          if (delta) {
            content += delta;
            await onDelta(delta);
          }
          if (chunk.usage) usage = usageFrom(chunk.usage, input.webSearch ? 1 : undefined);
          citations.push(...citationsFrom(chunk.choices?.[0]?.delta?.annotations));
          citations.push(...citationsFrom(chunk.choices?.[0]?.message?.annotations));
          finishReason = chunk.choices?.[0]?.finish_reason ?? finishReason;
          nativeFinishReason = chunk.choices?.[0]?.native_finish_reason ?? nativeFinishReason;
        }
      }
      if (done) break;
    }
  } catch (error) {
    const normalized = asOpenRouterError(error, input.signal);
    if (normalized.code === "connection" && !content.trim() && streamAttempt < 2 && !input.signal?.aborted) {
      await retryDelay(streamAttempt, input.signal);
      return streamChat(input, onDelta, streamAttempt + 1);
    }
    throw new OpenRouterError(normalized.message, normalized.status, normalized.code, streamAttempt + 1);
  } finally {
    reader.releaseLock();
  }

  if (!content.trim()) throw new OpenRouterError("モデルから空の応答が返されました。");
  return {
    content: content.trim(),
    usage,
    generationId,
    finishReason,
    nativeFinishReason,
    citations: uniqueCitations(citations),
    empty: false,
  };
}
