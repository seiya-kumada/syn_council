import assert from "node:assert/strict";
import test from "node:test";
import {
  debatePrompt,
  evidenceLedger,
  moderatorPrompt,
  researchPlanPrompt,
  researchSubjectPrompt,
  speakerSearchDecisionPrompt,
} from "../src/lib/prompts";
import type { DebateMessage, SessionConfig } from "../src/lib/types";

const config: SessionConfig = {
  mode: "economy",
  topic: "Model AlphaとModel Betaを比較する",
  objective: "現在の仕様を確認する",
  firstSpeaker: "a",
  agentA: { name: "AI A", model: "vendor/a", role: "賛成", webSearchEnabled: true, maxWebSearches: 3 },
  agentB: { name: "AI B", model: "vendor/b", role: "反対", webSearchEnabled: true, maxWebSearches: 3 },
  moderatorModel: "vendor/moderator",
  moderatorWebSearchEnabled: true,
  moderatorMaxWebSearches: 2,
  minRounds: 2,
  maxRounds: 5,
  maxTokens: 1000,
  maxCostUsd: 1,
  maxDurationMinutes: 30,
};

const research: DebateMessage = {
  id: 1,
  sessionId: "session",
  sequence: 1,
  cycle: 1,
  round: 0,
  speaker: "moderator",
  kind: "research",
  content: "Model Alphaの公式ページを確認した。",
  model: "vendor/moderator",
  generationId: "generation",
  finishReason: "stop",
  nativeFinishReason: "stop",
  usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20, costUsd: 0.01, webSearchRequests: 1, webSearchCostUsd: 0.005 },
  citations: [{ title: "Model Alpha - Official", url: "https://example.com/model-alpha" }],
  createdAt: "2026-07-20T00:00:00.000Z",
};

const direction: DebateMessage = {
  ...research,
  id: 2,
  sequence: 2,
  cycle: 2,
  speaker: "user",
  kind: "user_direction",
  content: "費用ではなく安全性の観点から再検討して",
  model: "user",
  usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, webSearchRequests: 0, webSearchCostUsd: 0 },
  citations: [],
};

test("事前調査プロンプトは検索を先に実行し暫定回答を禁止する", () => {
  const prompt = researchSubjectPrompt(config, "Model Alpha", "Model Alphaは現在提供されているか", "- Model Alpha（ID: vendor/model-alpha）");
  assert.match(prompt[0].content, /対象を1つに限定したWeb検索結果/);
  assert.match(prompt[0].content, /暫定回答は一切出力しない/);
  assert.match(prompt[0].content, /調査対象は「Model Alpha」だけ/);
  assert.match(prompt[1].content, /Model AlphaとModel Beta/);
});

test("一般的な調査ではOpenRouterカタログへの言及を含めない", () => {
  const prompt = researchSubjectPrompt(config, "東京都のEV購入補助金", "現在の補助額はいくらか", null);
  assert.doesNotMatch(prompt[0].content, /OpenRouter/);
  assert.doesNotMatch(prompt[1].content, /OpenRouter/);

  const plan = researchPlanPrompt(config, 3, "");
  assert.doesNotMatch(plan[1].content, /OpenRouter/);
});

test("司会はお題を限定せず調査計画をJSONで作る", () => {
  const prompt = researchPlanPrompt(config, 3, "Model Alpha、Model Beta");
  assert.match(prompt[0].content, /お題の種類を限定せず/);
  assert.match(prompt[0].content, /research_key/);
  assert.match(prompt[1].content, /Model Alpha、Model Beta/);
  assert.match(prompt[0].content, /questionは120文字以内/);
});

test("発言者は共有証拠を確認して検索要否を判定する", () => {
  const prompt = speakerSearchDecisionPrompt(config, [research], "a", 1, 2);
  assert.match(prompt[0].content, /重複検索しません/);
  assert.match(prompt[1].content, /https:\/\/example\.com\/model-alpha/);
  assert.match(prompt[0].content, /reasonは100文字以内/);
});

test("調査内容と引用URLを共有証拠へ含める", () => {
  const ledger = evidenceLedger([research]);
  assert.match(ledger, /Model Alphaの公式ページ/);
  assert.match(ledger, /https:\/\/example\.com\/model-alpha/);

  const debate = debatePrompt(config, [research], "a", 1, 2);
  const moderator = moderatorPrompt(config, [research], 1, 1);
  assert.match(debate[1].content, /https:\/\/example\.com\/model-alpha/);
  assert.match(moderator[1].content, /https:\/\/example\.com\/model-alpha/);
});

test("議論役へ検索前の推測を本文に残さないよう指示する", () => {
  const prompt = debatePrompt(config, [research], "b", 1, 2);
  assert.match(prompt[0].content, /検索前の推測や暫定回答を本文に残さない/);
  assert.match(prompt[0].content, /実在しない.*否定してはいけません/);
});

test("追加の切り口を調査・発言・司会・結論へ引き継ぐ", () => {
  const messages = [research, direction];
  const plan = researchPlanPrompt(config, 2, "", direction.content, ["Model Alpha|提供状況|2026-07-20"]);
  const debate = debatePrompt(config, messages, "a", 2);
  const moderator = moderatorPrompt(config, messages, 2);
  assert.match(plan[1].content, /安全性の観点/);
  assert.match(plan[1].content, /新たに必要な基礎調査だけ/);
  assert.match(plan[1].content, /Model Alpha\|提供状況/);
  assert.match(debate[1].content, /ユーザーからの追加の切り口/);
  assert.match(debate[1].content, /過去の結論をそのまま繰り返さず/);
  assert.match(moderator[1].content, /追加の切り口がある場合/);
  assert.match(moderator[0].content, /reasonは200文字以内/);
  assert.match(moderator[0].content, /next_instructionは300文字以内/);
});

test("長い調査履歴は議論役へ渡す前に圧縮する", () => {
  const manyResearch = Array.from({ length: 10 }, (_, index): DebateMessage => ({
    ...research,
    id: index + 10,
    sequence: index + 10,
    content: `調査${index}\n${"根拠データ".repeat(1000)}`,
    researchKey: `対象${index}|確認事項|2026-07-22`,
  }));
  const prompt = debatePrompt(config, manyResearch, "a", 1);
  assert.ok(prompt[1].content.length < 13000, `圧縮後の入力が長すぎます: ${prompt[1].content.length}`);
  assert.match(prompt[1].content, /古い調査4件は省略/);
});
