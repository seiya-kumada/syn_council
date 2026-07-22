import type {
  ModeratorDecision,
  SessionConfig,
  SessionRecord,
  SpeakerKey,
  TerminationReason,
} from "./types";

const asText = (value: unknown, fallback = "") =>
  typeof value === "string" ? value.trim() : fallback;

const asInt = (value: unknown, fallback: number, min: number, max: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max
    ? number
    : fallback;
};

const asNumber = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max
    ? number
    : fallback;
};

export function normalizeSessionConfig(input: unknown): SessionConfig {
  const source = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const rawA = source.agentA && typeof source.agentA === "object"
    ? (source.agentA as Record<string, unknown>)
    : {};
  const rawB = source.agentB && typeof source.agentB === "object"
    ? (source.agentB as Record<string, unknown>)
    : {};
  const mode = source.mode === "thorough" ? "thorough" : "economy";

  const config: SessionConfig = {
    mode,
    topic: asText(source.topic),
    objective: asText(source.objective),
    firstSpeaker: source.firstSpeaker === "b" ? "b" : "a",
    agentA: {
      name: asText(rawA.name, "AI A"),
      model: asText(rawA.model),
      role: asText(rawA.role, "お題を多角的に分析し、自分の立場を論証する"),
      webSearchEnabled: rawA.webSearchEnabled === true,
      maxWebSearches: asInt(rawA.maxWebSearches, 3, 1, 20),
    },
    agentB: {
      name: asText(rawB.name, "AI B"),
      model: asText(rawB.model),
      role: asText(rawB.role, "別の観点から検討し、必要に応じて反論する"),
      webSearchEnabled: rawB.webSearchEnabled === true,
      maxWebSearches: asInt(rawB.maxWebSearches, 3, 1, 20),
    },
    moderatorModel: asText(source.moderatorModel),
    moderatorWebSearchEnabled: source.moderatorWebSearchEnabled === true,
    moderatorMaxWebSearches: asInt(source.moderatorMaxWebSearches, 2, 1, 20),
    minRounds: asInt(source.minRounds, mode === "economy" ? 1 : 2, 1, mode === "economy" ? 2 : 20),
    maxRounds: asInt(source.maxRounds, mode === "economy" ? 2 : 10, 1, mode === "economy" ? 2 : 50),
    maxTokens: asInt(source.maxTokens, 1000, 100, mode === "economy" ? 1000 : 8000),
    maxCostUsd: asNumber(source.maxCostUsd, 1, 0.01, 1000),
    maxDurationMinutes: asInt(source.maxDurationMinutes, 30, 1, 240),
  };

  if (!config.topic) throw new Error("お題を入力してください。");
  if (!config.agentA.model || !config.agentB.model || !config.moderatorModel) {
    throw new Error("3つのAIモデルを設定してください。");
  }
  if (config.minRounds > config.maxRounds) {
    throw new Error("最小ラウンド数は最大ラウンド数以下にしてください。");
  }
  return config;
}

export function parseModeratorDecision(content: string, finishReason: string | null = null): ModeratorDecision {
  if (finishReason === "length") {
    throw new Error("司会のJSONが出力token上限により途中で終了しました。判定内容が不完全なため、安全のため議論を停止しました。");
  }
  const unfenced = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("司会の応答にJSONがありません。");
  const parsed = JSON.parse(unfenced.slice(start, end + 1)) as Record<string, unknown>;
  if (parsed.decision !== "continue" && parsed.decision !== "finish") {
    throw new Error("司会のdecisionが不正です。");
  }
  const reason = asText(parsed.reason);
  if (!reason) throw new Error("司会のreasonがありません。");
  return {
    decision: parsed.decision,
    reason,
    next_instruction: asText(parsed.next_instruction),
  };
}

export function otherSpeaker(speaker: SpeakerKey): SpeakerKey {
  return speaker === "a" ? "b" : "a";
}

export function summaryMaxTokens(config: SessionConfig) {
  return config.mode === "economy"
    ? 2400
    : Math.min(Math.max(config.maxTokens, 1200), 3000);
}

export function getHardStopReason(
  session: Pick<SessionRecord, "stopRequested" | "usage" | "completedRounds" | "cycleStartRound" | "cycleStartCostUsd" | "config" | "startedAt">,
  now = Date.now(),
): TerminationReason | null {
  if (session.stopRequested) return "user_stopped";
  if (session.usage.costUsd - session.cycleStartCostUsd >= session.config.maxCostUsd) return "cost_limit";
  if (session.completedRounds - session.cycleStartRound >= session.config.maxRounds) return "max_rounds";
  if (session.startedAt) {
    const deadline = new Date(session.startedAt).getTime() + session.config.maxDurationMinutes * 60_000;
    if (now >= deadline) return "time_limit";
  }
  return null;
}

export const terminationLabels: Record<TerminationReason, string> = {
  moderator_finished: "司会判断による終了",
  max_rounds: "最大ラウンド到達",
  cost_limit: "料金上限到達",
  time_limit: "最大実行時間到達",
  user_stopped: "ユーザーによる強制終了",
  api_error: "APIエラー",
  connection_error: "OpenRouterとの通信切断",
  request_timeout: "APIタイムアウト",
  invalid_moderator_response: "司会応答の解析エラー",
  app_interrupted: "アプリ中断",
};
