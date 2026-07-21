import type { Citation, OpenRouterModel } from "./types";

export interface ResearchPlanItem {
  researchKey: string;
  entity: string;
  question: string;
  reason: string;
}

export interface SpeakerSearchDecision {
  searchNeeded: boolean;
  researchKey: string;
  entity: string;
  question: string;
  reason: string;
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function jsonObject(content: string) {
  const unfenced = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("JSONオブジェクトがありません。");
  return JSON.parse(unfenced.slice(start, end + 1)) as Record<string, unknown>;
}

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

export function normalizeResearchKey(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, "").slice(0, 240);
}

export function parseResearchPlan(content: string, limit: number): ResearchPlanItem[] {
  const parsed = jsonObject(content);
  if (!Array.isArray(parsed.items)) throw new Error("調査計画にitemsがありません。");
  const result: ResearchPlanItem[] = [];
  const seen = new Set<string>();
  for (const raw of parsed.items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const entity = text(item.entity);
    const question = text(item.question);
    const researchKey = normalizeResearchKey(text(item.research_key));
    if (!entity || !question || !researchKey || seen.has(researchKey)) continue;
    seen.add(researchKey);
    result.push({ researchKey, entity, question, reason: text(item.reason) });
    if (result.length >= limit) break;
  }
  return result;
}

export function parseSpeakerSearchDecision(content: string): SpeakerSearchDecision {
  const parsed = jsonObject(content);
  const searchNeeded = parsed.search_needed === true;
  return {
    searchNeeded,
    researchKey: normalizeResearchKey(text(parsed.research_key)),
    entity: text(parsed.entity),
    question: text(parsed.question),
    reason: text(parsed.reason),
  };
}

export function coveredResearchKeys(messages: Array<{ kind: string; researchKey?: string | null; citations: Citation[] }>) {
  return new Set(messages
    .filter((message) => message.kind === "research" && message.researchKey && message.citations.length > 0)
    .map((message) => normalizeResearchKey(message.researchKey!)));
}

function modelDisplayName(model: OpenRouterModel) {
  const colon = model.name.lastIndexOf(":");
  return (colon >= 0 ? model.name.slice(colon + 1) : model.name).trim();
}

function modelAliases(model: OpenRouterModel) {
  const display = modelDisplayName(model);
  const words = display.split(/\s+/).filter(Boolean);
  const aliases: string[] = [];
  for (let length = words.length; length >= 1; length -= 1) {
    const alias = words.slice(0, length).join(" ");
    if (/\d/.test(alias) && normalize(alias).length >= 4) aliases.push(alias);
  }
  return aliases;
}

export function catalogSubjectsForTopic(topic: string, models: OpenRouterModel[]) {
  const normalizedTopic = normalize(topic);
  const candidates = [...new Set(models.flatMap(modelAliases))]
    .map((alias) => ({ alias, key: normalize(alias) }))
    .filter((item) => normalizedTopic.includes(item.key))
    .sort((left, right) => normalizedTopic.indexOf(left.key) - normalizedTopic.indexOf(right.key) || right.key.length - left.key.length)
    .map((item) => item.alias);
  const selected: string[] = [];
  for (const candidate of candidates) {
    const key = normalize(candidate);
    if (selected.some((item) => normalize(item).includes(key) || key.includes(normalize(item)))) continue;
    selected.push(candidate);
  }
  return selected;
}

function cleanSubject(value: string) {
  return value
    .trim()
    .replace(/^(?:比較対象|候補|対象)[:：]\s*/u, "")
    .replace(/(?:の|について|を)(?:最新|現在|公式|仕様|価格|料金|性能|ベンチマーク|比較|調査|検討|選択|選ん).*$/u, "")
    .replace(/[。！？!?]+$/u, "")
    .trim();
}

export function deriveResearchSubjects(topic: string, models: OpenRouterModel[], limit: number) {
  if (limit <= 0) return [];
  const subjects = catalogSubjectsForTopic(topic, models);
  const fragments = topic.split(/、|,|／|\n|\r/u).map(cleanSubject).filter((item) => item.length >= 2 && item.length <= 120);
  for (const fragment of fragments) {
    const key = normalize(fragment);
    if (!key || subjects.some((item) => normalize(item).includes(key) || key.includes(normalize(item)))) continue;
    subjects.push(fragment);
  }
  if (!subjects.length) subjects.push(topic.trim().slice(0, 160));
  return subjects.slice(0, limit);
}

export function matchingCatalogModels(subject: string, models: OpenRouterModel[]) {
  const key = normalize(subject);
  if (key.length < 4) return [];
  return models
    .filter((model) => {
      const fullIdentifiers = [modelDisplayName(model), model.id].map(normalize);
      const aliases = modelAliases(model).map(normalize);
      return fullIdentifiers.some((identifier) => identifier === key || key.includes(identifier))
        || aliases.some((alias) => alias === key || key.includes(alias));
    })
    .sort((left, right) => {
      const leftPro = /(?:^|-)pro$/i.test(left.id) ? 1 : 0;
      const rightPro = /(?:^|-)pro$/i.test(right.id) ? 1 : 0;
      return leftPro - rightPro || left.id.localeCompare(right.id);
    })
    .slice(0, 8);
}

export function shouldUseOpenRouterCatalog(subject: string, models: OpenRouterModel[]) {
  return matchingCatalogModels(subject, models).length > 0;
}

export function searchReasoningForModel(modelId: string, models: OpenRouterModel[]) {
  const model = models.find((item) => item.id === modelId);
  return model?.supportedParameters.includes("reasoning")
    ? { effort: "low" as const, exclude: true }
    : undefined;
}

export function structuredReasoningForModel(modelId: string, models: OpenRouterModel[]) {
  const model = models.find((item) => item.id === modelId);
  return model?.supportedParameters.includes("reasoning")
    ? { effort: "minimal" as const, exclude: true }
    : undefined;
}

export function emptyResearchExplanation(
  finishReason: string | null,
  nativeFinishReason: string | null,
  citationCount: number,
) {
  const reason = finishReason || nativeFinishReason;
  if (reason === "length") {
    return `Web検索と引用元${citationCount}件の取得は完了しましたが、モデルが出力token上限に到達し、表示用の本文を生成できませんでした。追加料金を避けるため自動再検索は行っていません。この項目は未確認として扱います。`;
  }
  if (reason === "content_filter") {
    return "Web検索は実行されましたが、コンテンツフィルターにより表示用の本文を取得できませんでした。この項目は未確認として扱います。";
  }
  return `Web検索は実行されましたが、モデルから表示用の本文を取得できませんでした${reason ? `（終了理由: ${reason}）` : ""}。追加料金を避けるため自動再検索は行っていません。この項目は未確認として扱います。`;
}

function perMillion(price: string | null) {
  if (!price) return "不明";
  const value = Number(price) * 1_000_000;
  return Number.isFinite(value) ? `$${value.toLocaleString("en-US", { maximumFractionDigits: 4 })}` : "不明";
}

export function catalogEvidence(subject: string, models: OpenRouterModel[]) {
  const matches = matchingCatalogModels(subject, models);
  if (!matches.length) return "OpenRouterの現在のモデル一覧に一致するモデルはありませんでした。これは開発元に存在しないことを意味しません。";
  return matches.map((model) =>
    `- ${model.name}（ID: ${model.id}、コンテキスト長: ${model.contextLength?.toLocaleString() ?? "不明"}、入力: ${perMillion(model.promptPrice)}/100万token、出力: ${perMillion(model.completionPrice)}/100万token）`,
  ).join("\n");
}

export function catalogCitations(subject: string, models: OpenRouterModel[]): Citation[] {
  return matchingCatalogModels(subject, models).map((model) => ({
    title: `${model.name} - OpenRouter`,
    url: `https://openrouter.ai/${model.id}`,
  }));
}
