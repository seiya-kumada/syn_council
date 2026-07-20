import assert from "node:assert/strict";
import test from "node:test";
import { estimateChatCost } from "../src/lib/budget";
import type { OpenRouterModel } from "../src/lib/types";

const models: OpenRouterModel[] = [{
  id: "vendor/expensive",
  name: "Expensive Model",
  contextLength: 100_000,
  promptPrice: "0.00001",
  completionPrice: "0.00005",
  webSearchPrice: null,
  supportedParameters: [],
}];

test("モデル単価・プロンプト量・出力上限から保守的に料金を見積もる", () => {
  const estimate = estimateChatCost({
    modelId: "vendor/expensive",
    messages: [{ content: "a".repeat(3_000) }],
    maxTokens: 1_200,
    models,
  });
  assert.ok(estimate > 0.08);
});

test("Web検索では検索結果用tokenと検索料金を予約する", () => {
  const withoutSearch = estimateChatCost({ modelId: "vendor/expensive", messages: [{ content: "test" }], maxTokens: 1_200, models });
  const withSearch = estimateChatCost({ modelId: "vendor/expensive", messages: [{ content: "test" }], maxTokens: 1_200, models, webSearch: true });
  assert.ok(withSearch > withoutSearch + 0.09);
});

test("料金情報がないモデルでも最低限の予約額を返す", () => {
  assert.equal(estimateChatCost({ modelId: "unknown/model", messages: [{ content: "test" }], maxTokens: 1_000, models: [] }), 0.02);
});
