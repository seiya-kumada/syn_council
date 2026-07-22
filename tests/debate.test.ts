import assert from "node:assert/strict";
import test from "node:test";
import { getHardStopReason, normalizeSessionConfig, otherSpeaker, parseModeratorDecision, summaryMaxTokens, terminationLabels } from "../src/lib/debate";
import type { SessionRecord } from "../src/lib/types";

const valid = {
  topic: "テスト議題",
  objective: "結論を出す",
  firstSpeaker: "b",
  agentA: { name: "賛成", model: "vendor/model-a", role: "賛成する" },
  agentB: { name: "反対", model: "vendor/model-b", role: "反対する" },
  moderatorModel: "vendor/moderator",
  minRounds: 2,
  maxRounds: 10,
  maxTokens: 1000,
  maxCostUsd: 1,
  maxDurationMinutes: 30,
};

test("セッション設定を正規化し、ユーザー指定の先攻を保持する", () => {
  const config = normalizeSessionConfig(valid);
  assert.equal(config.mode, "economy");
  assert.equal(config.firstSpeaker, "b");
  assert.equal(otherSpeaker(config.firstSpeaker), "a");
  assert.equal(config.agentA.webSearchEnabled, false);
  assert.equal(config.agentA.maxWebSearches, 3);
});

test("詳細モードを明示した場合だけ詳細進行を使用する", () => {
  assert.equal(normalizeSessionConfig({ ...valid, mode: "thorough" }).mode, "thorough");
});

test("低コストモードはラウンド数と1発言tokenを安全値へ制限する", () => {
  const config = normalizeSessionConfig({ ...valid, maxRounds: 10, maxTokens: 4000 });
  assert.equal(config.maxRounds, 2);
  assert.equal(config.maxTokens, 1000);
  assert.equal(summaryMaxTokens(config), 2400);
});

test("AIごとのWeb検索設定を正規化する", () => {
  const config = normalizeSessionConfig({
    ...valid,
    agentA: { ...valid.agentA, webSearchEnabled: true, maxWebSearches: 5 },
    moderatorWebSearchEnabled: true,
    moderatorMaxWebSearches: 2,
  });
  assert.equal(config.agentA.webSearchEnabled, true);
  assert.equal(config.agentA.maxWebSearches, 5);
  assert.equal(config.moderatorWebSearchEnabled, true);
  assert.equal(config.moderatorMaxWebSearches, 2);
});

test("必須のモデルが欠けている設定を拒否する", () => {
  assert.throws(() => normalizeSessionConfig({ ...valid, moderatorModel: "" }), /3つのAIモデル/);
});

test("最小ラウンドが最大ラウンドを超える設定を拒否する", () => {
  assert.throws(() => normalizeSessionConfig({ ...valid, mode: "thorough", minRounds: 11 }), /最大ラウンド数以下/);
});

test("コードフェンス付きの司会JSONを解釈する", () => {
  const decision = parseModeratorDecision('```json\n{"decision":"continue","reason":"未検討","next_instruction":"費用を比較"}\n```');
  assert.deepEqual(decision, { decision: "continue", reason: "未検討", next_instruction: "費用を比較" });
});

test("不正な司会判定を拒否する", () => {
  assert.throws(() => parseModeratorDecision('{"decision":"maybe","reason":"不明"}'), /decision/);
});

test("token上限で途中終了した司会JSONは原因を明示して拒否する", () => {
  assert.throws(
    () => parseModeratorDecision('{"decision":"continue","reason":"途中', "length"),
    /出力token上限により途中で終了/,
  );
});

function session(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: "test",
    config: normalizeSessionConfig(valid),
    status: "running",
    terminationReason: null,
    errorMessage: null,
    stopRequested: false,
    cycleNumber: 1,
    cycleStartRound: 0,
    cycleStartCostUsd: 0,
    completedRounds: 0,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, webSearchRequests: 0, webSearchCostUsd: 0 },
    finalSummary: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null,
    ...overrides,
  };
}

test("ユーザー停止を最優先で検出する", () => {
  assert.equal(getHardStopReason(session({ stopRequested: true, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 2, webSearchRequests: 0, webSearchCostUsd: 0 } })), "user_stopped");
});

test("料金、ラウンド、時間のハード上限を検出する", () => {
  assert.equal(getHardStopReason(session({ usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 1, webSearchRequests: 1, webSearchCostUsd: 0.005 } })), "cost_limit");
  assert.equal(getHardStopReason(session({ completedRounds: 10 })), "max_rounds");
  assert.equal(getHardStopReason(session(), new Date("2026-01-01T00:31:00.000Z").getTime()), "time_limit");
});

test("再議論では料金とラウンドの上限を新しいサイクルから数える", () => {
  const resumed = session({
    cycleNumber: 2,
    cycleStartRound: 10,
    completedRounds: 11,
    cycleStartCostUsd: 0.8,
    startedAt: null,
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0.9, webSearchRequests: 1, webSearchCostUsd: 0.005 },
  });
  assert.equal(getHardStopReason(resumed), null);
  assert.equal(getHardStopReason({ ...resumed, completedRounds: 20 }), "max_rounds");
  assert.equal(getHardStopReason({ ...resumed, usage: { ...resumed.usage, costUsd: 1.8 } }), "cost_limit");
});

test("通信切断をユーザー向けの終了理由として表示できる", () => {
  assert.equal(terminationLabels.connection_error, "OpenRouterとの通信切断");
});
