import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogCitations,
  catalogEvidence,
  coveredResearchKeys,
  deriveResearchSubjects,
  emptyResearchExplanation,
  matchingCatalogModels,
  parseResearchPlan,
  parseSpeakerSearchDecision,
  shouldUseOpenRouterCatalog,
  searchReasoningForModel,
  structuredReasoningForModel,
} from "../src/lib/research";
import type { OpenRouterModel } from "../src/lib/types";

const models: OpenRouterModel[] = [
  { id: "anthropic/claude-fable-5", name: "Anthropic: Claude Fable 5", contextLength: 1_000_000, promptPrice: "0.00001", completionPrice: "0.00005", webSearchPrice: "0.01", supportedParameters: [] },
  { id: "openai/gpt-5.6-sol", name: "OpenAI: GPT-5.6 Sol", contextLength: 1_050_000, promptPrice: "0.000005", completionPrice: "0.00003", webSearchPrice: "0.01", supportedParameters: [] },
  { id: "openai/gpt-5.6-terra", name: "OpenAI: GPT-5.6 Terra", contextLength: 1_050_000, promptPrice: "0.0000025", completionPrice: "0.000015", webSearchPrice: "0.01", supportedParameters: [] },
  { id: "moonshotai/kimi-k3", name: "MoonshotAI: Kimi K3", contextLength: 1_048_576, promptPrice: "0.000003", completionPrice: "0.000015", webSearchPrice: null, supportedParameters: ["max_tokens", "reasoning", "reasoning_effort"] },
];

test("比較題からモデル候補を個別の調査対象へ分割する", () => {
  const subjects = deriveResearchSubjects(
    "Claude Fable 5、GPT-5.6、Kimi K3の最新仕様・価格を比較してください。",
    models,
    5,
  );
  assert.deepEqual(subjects, ["Claude Fable 5", "GPT-5.6", "Kimi K3"]);
});

test("モデルファミリー名をOpenRouterの個別モデルへ照合する", () => {
  const matches = matchingCatalogModels("GPT-5.6", models);
  assert.deepEqual(matches.map((model) => model.id), ["openai/gpt-5.6-sol", "openai/gpt-5.6-terra"]);
  assert.match(catalogEvidence("GPT-5.6", models), /入力: \$5\/100万token/);
  assert.ok(catalogCitations("Kimi K3", models).some((citation) => citation.url.endsWith("moonshotai/kimi-k3")));
});

test("一般的な調査対象ではOpenRouterカタログを使用しない", () => {
  assert.equal(shouldUseOpenRouterCatalog("東京都のEV購入補助金", models), false);
  assert.equal(shouldUseOpenRouterCatalog("集合住宅の充電設備", models), false);
  assert.equal(shouldUseOpenRouterCatalog("Anthropicの安全方針", models), false);
  assert.equal(shouldUseOpenRouterCatalog("GPT-5.6の提供状況", models), true);
  assert.equal(shouldUseOpenRouterCatalog("anthropic/claude-fable-5", models), true);
});

test("Web検索ではreasoning対応モデルの推論量をlowに抑える", () => {
  assert.deepEqual(searchReasoningForModel("moonshotai/kimi-k3", models), { effort: "low", exclude: true });
  const withoutReasoning = { ...models[0], id: "vendor/plain", supportedParameters: ["max_tokens"] };
  assert.equal(searchReasoningForModel("vendor/plain", [withoutReasoning]), undefined);
});

test("構造化JSON応答ではreasoningをminimalに抑える", () => {
  assert.deepEqual(structuredReasoningForModel("moonshotai/kimi-k3", models), { effort: "minimal", exclude: true });
  assert.equal(structuredReasoningForModel("unknown/model", models), undefined);
});

test("空本文の終了理由がtoken上限なら再検索せず原因を表示する", () => {
  const explanation = emptyResearchExplanation("length", "length", 5);
  assert.match(explanation, /引用元5件/);
  assert.match(explanation, /出力token上限/);
  assert.match(explanation, /自動再検索は行っていません/);
});

test("検索予算に合わせて調査対象数を制限する", () => {
  const subjects = deriveResearchSubjects("Claude Fable 5、GPT-5.6、Kimi K3", models, 2);
  assert.deepEqual(subjects, ["Claude Fable 5", "GPT-5.6"]);
});

test("汎用調査計画と発言前検索判断を解析する", () => {
  const plan = parseResearchPlan(JSON.stringify({ items: [
    { research_key: "制度A|施行日|2026-07-20", entity: "制度A", question: "施行日はいつか", reason: "時点確認" },
  ] }), 3);
  assert.equal(plan[0].entity, "制度A");

  const decision = parseSpeakerSearchDecision(JSON.stringify({
    search_needed: true,
    research_key: "制度A|対象者|2026-07-20",
    entity: "制度A",
    question: "対象者は誰か",
    reason: "共有証拠にない",
  }));
  assert.equal(decision.searchNeeded, true);
  assert.equal(decision.entity, "制度A");
});

test("確認済みの証拠キーを重複検索対象から除外できる", () => {
  const keys = coveredResearchKeys([{ kind: "research", researchKey: "Model Alpha|価格|2026-07-20", citations: [{ title: "公式", url: "https://example.com" }] }]);
  assert.ok(keys.has("modelalpha|価格|2026-07-20"));
});
