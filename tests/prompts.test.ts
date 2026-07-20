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
  round: 0,
  speaker: "moderator",
  kind: "research",
  content: "Model Alphaの公式ページを確認した。",
  model: "vendor/moderator",
  generationId: "generation",
  usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20, costUsd: 0.01, webSearchRequests: 1, webSearchCostUsd: 0.005 },
  citations: [{ title: "Model Alpha - Official", url: "https://example.com/model-alpha" }],
  createdAt: "2026-07-20T00:00:00.000Z",
};

test("事前調査プロンプトは検索を先に実行し暫定回答を禁止する", () => {
  const prompt = researchSubjectPrompt(config, "Model Alpha", "Model Alphaは現在提供されているか", "- Model Alpha（ID: vendor/model-alpha）");
  assert.match(prompt[0].content, /対象を1つに限定したWeb検索結果/);
  assert.match(prompt[0].content, /暫定回答は一切出力しない/);
  assert.match(prompt[0].content, /調査対象は「Model Alpha」だけ/);
  assert.match(prompt[1].content, /Model AlphaとModel Beta/);
});

test("司会はお題を限定せず調査計画をJSONで作る", () => {
  const prompt = researchPlanPrompt(config, 3, "Model Alpha、Model Beta");
  assert.match(prompt[0].content, /お題の種類を限定せず/);
  assert.match(prompt[0].content, /research_key/);
  assert.match(prompt[1].content, /Model Alpha、Model Beta/);
});

test("発言者は共有証拠を確認して検索要否を判定する", () => {
  const prompt = speakerSearchDecisionPrompt(config, [research], "a", 1, 2);
  assert.match(prompt[0].content, /重複検索しません/);
  assert.match(prompt[1].content, /https:\/\/example\.com\/model-alpha/);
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
