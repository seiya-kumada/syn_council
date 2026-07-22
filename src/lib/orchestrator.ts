import "server-only";

import {
  addMessage,
  finishSession,
  getSession,
  listMessages,
  saveFinalSummary,
  setCompletedRounds,
} from "./db";
import { estimateChatCost } from "./budget";
import { getHardStopReason, otherSpeaker, parseModeratorDecision, summaryMaxTokens } from "./debate";
import { completeChat, fetchModels, OpenRouterError, streamChat } from "./openrouter";
import {
  debatePrompt,
  latestUserDirection,
  moderatorPrompt,
  researchPlanPrompt,
  researchSubjectPrompt,
  speakerSearchDecisionPrompt,
  summaryPrompt,
} from "./prompts";
import {
  catalogCitations,
  catalogEvidence,
  catalogSubjectsForTopic,
  coveredResearchKeys,
  deriveResearchSubjects,
  emptyResearchExplanation,
  normalizeResearchKey,
  parseResearchPlan,
  parseSpeakerSearchDecision,
  shouldUseOpenRouterCatalog,
  searchReasoningForModel,
  structuredReasoningForModel,
  type ResearchPlanItem,
} from "./research";
import type { DebateMessage, OpenRouterModel, SessionRecord, SpeakerKey, TerminationReason } from "./types";

export type DebateEvent =
  | { type: "state"; session: SessionRecord }
  | { type: "message_start"; speaker: "a" | "b" | "moderator"; kind: DebateMessage["kind"]; cycle: number; round: number }
  | { type: "message_delta"; text: string }
  | { type: "message_complete"; message: DebateMessage; session: SessionRecord }
  | { type: "moderator"; decision: "continue" | "finish"; reason: string; nextInstruction: string }
  | { type: "error"; message: string }
  | { type: "done"; session: SessionRecord };

type Emit = (event: DebateEvent) => void;
type AiSpeaker = "a" | "b" | "moderator";

const ECONOMY_TOKENS = {
  researchPlan: 500,
  searchDecision: 320,
  research: 900,
  firstDebate: 1000,
  rebuttal: 700,
  moderatorDecision: 360,
} as const;

class IncompleteSummaryError extends Error {}

function usedSearches(messages: DebateMessage[], speaker: AiSpeaker, cycle: number) {
  return messages
    .filter((message) => message.speaker === speaker && message.cycle === cycle)
    .reduce((total, message) => total + message.usage.webSearchRequests, 0);
}

function remainingSearches(session: SessionRecord, speaker: AiSpeaker) {
  const messages = session.messages ?? [];
  if (speaker === "a") {
    if (!session.config.agentA.webSearchEnabled) return 0;
    const used = usedSearches(messages, "a", session.cycleNumber);
    return session.config.mode === "economy"
      ? (used === 0 ? 1 : 0)
      : Math.max(0, session.config.agentA.maxWebSearches - used);
  }
  if (speaker === "b") {
    if (!session.config.agentB.webSearchEnabled) return 0;
    const used = usedSearches(messages, "b", session.cycleNumber);
    return session.config.mode === "economy"
      ? (used === 0 ? 1 : 0)
      : Math.max(0, session.config.agentB.maxWebSearches - used);
  }
  return session.config.moderatorWebSearchEnabled
    ? Math.max(0, session.config.moderatorMaxWebSearches - usedSearches(messages, "moderator", session.cycleNumber))
    : 0;
}

function currentOrThrow(id: string) {
  const session = getSession(id, true);
  if (!session) throw new Error("セッションが見つかりません。");
  return session;
}

class BudgetLimitError extends Error {}

function ensureBudget(
  session: SessionRecord,
  stage: string,
  modelId: string,
  messages: Array<{ content: string }>,
  maxTokens: number,
  models: OpenRouterModel[],
  webSearch = false,
  allowSummaryReserve = false,
) {
  const estimate = estimateChatCost({ modelId, messages, maxTokens, models, webSearch });
  const cycleCost = Math.max(0, session.usage.costUsd - session.cycleStartCostUsd);
  const remaining = Math.max(0, session.config.maxCostUsd - cycleCost);
  const summaryReserve = session.config.mode === "economy" && !allowSummaryReserve
    ? session.config.maxCostUsd * 0.2
    : 0;
  const spendable = Math.max(0, remaining - summaryReserve);
  if (estimate > spendable) {
    const reserveText = summaryReserve > 0
      ? ` 最終要約用に$${summaryReserve.toFixed(3)}を確保しています。`
      : "";
    throw new BudgetLimitError(`${stage}を開始するには約$${estimate.toFixed(3)}必要ですが、この処理に使える残額は$${spendable.toFixed(3)}です。${reserveText}上限超過を防ぐため、APIを呼び出す前に探索を終了します。`);
  }
}

async function runTargetedResearch(
  sessionId: string,
  speaker: AiSpeaker,
  model: string,
  item: ResearchPlanItem,
  models: OpenRouterModel[],
  round: number,
  signal: AbortSignal,
  emit: Emit,
) {
  const session = currentOrThrow(sessionId);
  const direction = latestUserDirection(session.messages ?? []);
  const useCatalog = shouldUseOpenRouterCatalog(item.entity, models);
  const catalogText = useCatalog ? catalogEvidence(item.entity, models) : null;
  const catalogSources = useCatalog ? catalogCitations(item.entity, models) : [];
  const researchMessages = researchSubjectPrompt(session.config, item.entity, item.question, catalogText, direction);
  const researchMaxTokens = session.config.mode === "economy"
    ? Math.min(session.config.maxTokens, ECONOMY_TOKENS.research)
    : Math.min(Math.max(session.config.maxTokens * 2, 1800), 3000);
  ensureBudget(session, `「${item.question}」のWeb検索`, model, researchMessages, researchMaxTokens, models, true);
  emit({ type: "message_start", speaker, kind: "research", cycle: session.cycleNumber, round });
  let result;
  try {
    result = await completeChat({
      model,
      messages: researchMessages,
      maxTokens: researchMaxTokens,
      signal,
      webSearch: { remainingRequests: 1 },
      reasoning: searchReasoningForModel(model, models),
    });
  } catch (error) {
    if (error instanceof OpenRouterError) {
      throw new OpenRouterError(`「${item.question}」のWeb検索中: ${error.message}`, error.status, error.code, error.attempts);
    }
    throw error;
  }
  const citations = [...new Map([...catalogSources, ...result.citations].map((citation) => [citation.url, citation])).values()];
  const message = addMessage({
    sessionId,
    round,
    speaker,
    kind: "research",
    content: `# 調査対象: ${item.entity}\n\n## 検証する質問\n${item.question}${catalogText ? `\n\n## OpenRouterモデル一覧による確認\n${catalogText}` : ""}\n\n## Web調査結果\n${result.empty ? emptyResearchExplanation(result.finishReason, result.nativeFinishReason, citations.length) : result.content}${citations.length ? "" : "\n\n参照元を取得できなかったため、この項目は未確認です。"}`,
    model,
    generationId: result.generationId,
    finishReason: result.finishReason,
    nativeFinishReason: result.nativeFinishReason,
    usage: result.usage,
    citations,
    researchKey: citations.length ? item.researchKey : null,
    researchQuestion: item.question,
  });
  emit({ type: "message_complete", message, session: currentOrThrow(sessionId) });
  return message;
}

async function runPreflightResearch(sessionId: string, signal: AbortSignal, emit: Emit) {
  const session = currentOrThrow(sessionId);
  if ((session.messages ?? []).some((message) => message.kind === "research_plan" && message.cycle === session.cycleNumber)) return;
  const moderatorRemaining = Math.min(
    remainingSearches(session, "moderator"),
    session.config.mode === "economy" ? 3 : Number.POSITIVE_INFINITY,
  );
  if (moderatorRemaining <= 0) return;

  const models = await fetchModels();
  const direction = latestUserDirection(session.messages ?? []);
  const existingResearchKeys = [...coveredResearchKeys(session.messages ?? [])];
  const catalogHints = catalogSubjectsForTopic(`${session.config.topic} ${direction}`, models);
  const planMessages = researchPlanPrompt(session.config, moderatorRemaining, catalogHints.join("、"), direction, existingResearchKeys);
  const planMaxTokens = session.config.mode === "economy" ? ECONOMY_TOKENS.researchPlan : 1600;
  ensureBudget(session, "司会の調査計画", session.config.moderatorModel, planMessages, planMaxTokens, models);
  emit({ type: "message_start", speaker: "moderator", kind: "research_plan", cycle: session.cycleNumber, round: session.cycleStartRound });
  const planResult = await completeChat({
    model: session.config.moderatorModel,
    messages: planMessages,
    maxTokens: planMaxTokens,
    jsonMode: true,
    signal,
    reasoning: structuredReasoningForModel(session.config.moderatorModel, models),
    strictMaxTokens: session.config.mode === "economy",
  });
  let plan: ResearchPlanItem[];
  try {
    plan = parseResearchPlan(planResult.content, moderatorRemaining);
  } catch {
    plan = deriveResearchSubjects(session.config.topic, models, moderatorRemaining).map((entity) => ({
      researchKey: normalizeResearchKey(`${entity}|${direction || "基礎事実"}|${new Date().toISOString().slice(0, 10)}`),
      entity,
      question: `${entity}について、${direction ? `「${direction}」を検討するため` : "この議論の前提となる"}現在の基礎事実は何か。`,
      reason: "司会の調査計画を解析できなかったための代替項目",
    }));
  }
  const planMessage = addMessage({
    sessionId,
    round: session.cycleStartRound,
    speaker: "moderator",
    kind: "research_plan",
    content: plan.length
      ? plan.map((item, index) => `${index + 1}. ${item.question}\n   理由: ${item.reason || "議論の前提確認"}`).join("\n")
      : "司会は、議論開始前に必須となる外部事実の検索は不要と判断しました。",
    model: session.config.moderatorModel,
    generationId: planResult.generationId,
    finishReason: planResult.finishReason,
    nativeFinishReason: planResult.nativeFinishReason,
    usage: planResult.usage,
  });
  emit({ type: "message_complete", message: planMessage, session: currentOrThrow(sessionId) });

  for (const item of plan) {
    const current = currentOrThrow(sessionId);
    if (getHardStopReason(current) || remainingSearches(current, "moderator") <= 0) break;
    if (coveredResearchKeys(current.messages ?? []).has(item.researchKey)) continue;
    await runTargetedResearch(sessionId, "moderator", current.config.moderatorModel, item, models, current.cycleStartRound, signal, emit);
  }
}

function statusFor(reason: TerminationReason): SessionRecord["status"] {
  if (reason === "moderator_finished" || reason === "max_rounds") return "completed";
  if (reason === "api_error" || reason === "connection_error" || reason === "request_timeout" || reason === "invalid_moderator_response") return "error";
  return "stopped";
}

function readableExecutionError(error: unknown, stage: string) {
  if (error instanceof BudgetLimitError) return error.message;
  if (error instanceof OpenRouterError) {
    if (error.code === "connection") {
      return `${stage}中にOpenRouterとの通信が切断されました。${error.attempts}回試行しましたが復旧できなかったため停止しました。完了済みの調査・発言は保存され、「途中から再開」で再利用できます。詳細: ${error.message}`;
    }
    if (error.code === "timeout") {
      return `${stage}中にOpenRouterが120秒以内に応答しなかったため停止しました。完了済みの調査・発言は保存されています。`;
    }
    if (error.code === "aborted") return "ユーザー操作によりセッションを停止しました。";
    return `${stage}中にOpenRouter APIエラーが発生しました${error.status ? `（HTTP ${error.status}）` : ""}: ${error.message}`;
  }
  return `${stage}中にエラーが発生しました: ${error instanceof Error ? error.message : "不明なエラー"}`;
}

function terminationDetail(session: SessionRecord, reason: TerminationReason, errorMessage: string) {
  if (errorMessage) return errorMessage;
  switch (reason) {
    case "moderator_finished": return "司会が主要論点の検討を終え、これ以上の継続に実用的な価値がないと判断しました。";
    case "max_rounds": return `設定した最大ラウンド数（${session.config.maxRounds}）に到達しました。`;
    case "cost_limit": return `累計料金が設定上限 ${session.config.maxCostUsd.toFixed(2)} USD に到達しました。`;
    case "time_limit": return `設定した最大実行時間（${session.config.maxDurationMinutes}分）に到達しました。`;
    case "user_stopped": return "ユーザーが「強制終了」を実行しました。";
    case "request_timeout": return "OpenRouterが120秒以内に応答しなかったため停止しました。";
    case "connection_error": return "OpenRouterとの通信が切断され、自動再試行でも復旧できませんでした。";
    case "invalid_moderator_response": return "司会モデルの応答を継続・終了判定のJSONとして解釈できませんでした。";
    case "app_interrupted": return "アプリの終了または再起動により、実行中のセッションが中断されました。";
    default: return "OpenRouter APIの呼び出し中にエラーが発生しました。";
  }
}

async function generateSummary(sessionId: string, signal: AbortSignal, emit: Emit) {
  const session = currentOrThrow(sessionId);
  const round = session.completedRounds;
  const messages = summaryPrompt(session.config, session.messages ?? []);
  const maxTokens = summaryMaxTokens(session.config);
  const models = await fetchModels();
  ensureBudget(session, "最終要約の生成", session.config.moderatorModel, messages, maxTokens, models, false, true);
  emit({ type: "message_start", speaker: "moderator", kind: "summary", cycle: session.cycleNumber, round });
  const result = await streamChat({
    model: session.config.moderatorModel,
    messages,
    maxTokens,
    signal,
    reasoning: structuredReasoningForModel(session.config.moderatorModel, models),
  }, (text) => emit({ type: "message_delta", text }));
  const message = addMessage({
    sessionId,
    round,
    speaker: "moderator",
    kind: "summary",
    content: result.content,
    model: session.config.moderatorModel,
    generationId: result.generationId,
    finishReason: result.finishReason,
    nativeFinishReason: result.nativeFinishReason,
    usage: result.usage,
  });
  emit({ type: "message_complete", message, session: currentOrThrow(sessionId) });
  if (result.finishReason === "length" || result.nativeFinishReason === "length" || result.nativeFinishReason === "MAX_TOKENS") {
    throw new IncompleteSummaryError("最終要約が出力token上限に達したため、未完了の本文を最終結果として確定しませんでした。「要約を生成」から再試行できます。");
  }
  saveFinalSummary(sessionId, result.content);
}

export async function runDebate(sessionId: string, signal: AbortSignal, emit: Emit) {
  let activePartial: {
    speaker: "a" | "b" | "moderator";
    kind: DebateMessage["kind"];
    round: number;
    model: string;
    content: string;
  } | null = null;
  let termination: TerminationReason | null = null;
  let errorMessage = "";
  let activeStage = "セッションの準備";
  let summaryAttempted = false;

  try {
    let session = currentOrThrow(sessionId);
    emit({ type: "state", session });
    activeStage = "司会の調査計画・基礎検索";
    await runPreflightResearch(sessionId, signal, emit);
    session = currentOrThrow(sessionId);
    const order: SpeakerKey[] = [session.config.firstSpeaker, otherSpeaker(session.config.firstSpeaker)];

    const cycleLastRound = session.cycleStartRound + session.config.maxRounds;
    for (let round = session.completedRounds + 1; round <= cycleLastRound; round += 1) {
      session = currentOrThrow(sessionId);
      termination = getHardStopReason(session);
      if (termination) break;

      for (const speaker of order) {
        session = currentOrThrow(sessionId);
        termination = getHardStopReason(session);
        if (termination && termination !== "max_rounds") break;
        const agent = speaker === "a" ? session.config.agentA : session.config.agentB;
        const existingDebate = (session.messages ?? []).some((message) =>
          message.cycle === session.cycleNumber &&
          message.round === round &&
          message.speaker === speaker &&
          message.kind === "debate",
        );
        if (existingDebate) continue;
        const webSearchRemaining = remainingSearches(session, speaker);
        const models = await fetchModels();
        const supportModel = session.config.mode === "economy"
          ? session.config.moderatorModel
          : agent.model;
        let verificationNote = webSearchRemaining > 0
          ? "共有証拠を確認し、追加検索は不要と判断"
          : "検索枠がないため、共有証拠にない外部事実は未確認として扱う";

        if (webSearchRemaining > 0) {
          const previousDecision = [...(session.messages ?? [])].reverse().find((message) =>
            message.cycle === session.cycleNumber &&
            message.round === round &&
            message.speaker === speaker &&
            message.kind === "research_decision",
          );
          let searchDecision;
          if (previousDecision) {
            try {
              searchDecision = parseSpeakerSearchDecision(previousDecision.content);
              verificationNote = "通信失敗前の検索要否判定を再利用";
            } catch {
              verificationNote = "通信失敗前の判定を再利用できないため、共有証拠だけを使用";
            }
          }
          if (!searchDecision) {
            activeStage = `${agent.name}の発言前ファクトチェック`;
            const decisionMessages = speakerSearchDecisionPrompt(session.config, session.messages ?? [], speaker, round, webSearchRemaining);
            const decisionMaxTokens = session.config.mode === "economy" ? ECONOMY_TOKENS.searchDecision : 1200;
            ensureBudget(session, activeStage, supportModel, decisionMessages, decisionMaxTokens, models);
            const decisionResult = await completeChat({
              model: supportModel,
              messages: decisionMessages,
              maxTokens: decisionMaxTokens,
              jsonMode: true,
              signal,
              reasoning: structuredReasoningForModel(supportModel, models),
              strictMaxTokens: session.config.mode === "economy",
            });
            addMessage({
              sessionId,
              round,
              speaker,
              kind: "research_decision",
              content: decisionResult.content || "検索要否の応答が空だったため、共有証拠だけを使用します。",
              model: supportModel,
              generationId: decisionResult.generationId,
              finishReason: decisionResult.finishReason,
              nativeFinishReason: decisionResult.nativeFinishReason,
              usage: decisionResult.usage,
            });
            session = currentOrThrow(sessionId);
            try {
              searchDecision = parseSpeakerSearchDecision(decisionResult.content);
            } catch {
              searchDecision = {
                searchNeeded: false,
                researchKey: "",
                entity: "",
                question: "",
                reason: "検索要否を解析できなかったため、追加料金を避けて共有証拠だけを使用する",
              };
            }
          }

          if (searchDecision.searchNeeded) {
            const entity = searchDecision.entity || session.config.topic;
            const question = searchDecision.question || `${entity}について、発言の根拠となる現在の事実は何か。`;
            const researchKey = searchDecision.researchKey
              || normalizeResearchKey(`${entity}|${question}|${new Date().toISOString().slice(0, 10)}`);
            const keys = coveredResearchKeys(session.messages ?? []);
            if (keys.has(researchKey)) {
              verificationNote = `証拠キー「${researchKey}」は確認済みのため、重複検索を省略`;
            } else {
              const research = await runTargetedResearch(sessionId, speaker, supportModel, {
                researchKey,
                entity,
                question,
                reason: searchDecision.reason,
              }, models, round, signal, emit);
              verificationNote = research.researchKey && research.citations.length
                ? `「${question}」を追加検索し、共有証拠台帳へ登録済み`
                : `「${question}」を検索したが有効な確認結果を得られず、未確認として扱う`;
              session = currentOrThrow(sessionId);
            }
          } else {
            verificationNote = searchDecision.reason || verificationNote;
          }
        }

        activeStage = `${agent.name}の発言生成`;
        const debateMessages = debatePrompt(session.config, session.messages ?? [], speaker, round, 0, verificationNote);
        const debateMaxTokens = session.config.mode === "economy"
          ? Math.min(session.config.maxTokens, round === session.cycleStartRound + 1 ? ECONOMY_TOKENS.firstDebate : ECONOMY_TOKENS.rebuttal)
          : session.config.maxTokens;
        ensureBudget(session, activeStage, agent.model, debateMessages, debateMaxTokens, models);
        activePartial = { speaker, kind: "debate", round, model: agent.model, content: "" };
        emit({ type: "message_start", speaker, kind: "debate", cycle: session.cycleNumber, round });
        const result = await streamChat({
          model: agent.model,
          messages: debateMessages,
          maxTokens: debateMaxTokens,
          signal,
        }, (text) => {
          if (activePartial) activePartial.content += text;
          emit({ type: "message_delta", text });
        });
        const message = addMessage({
          sessionId,
          round,
          speaker,
          kind: "debate",
          content: result.content,
          model: agent.model,
          generationId: result.generationId,
          finishReason: result.finishReason,
          nativeFinishReason: result.nativeFinishReason,
          usage: result.usage,
          citations: result.citations,
        });
        activePartial = null;
        session = currentOrThrow(sessionId);
        emit({ type: "message_complete", message, session });
      }
      if (termination) break;

      session = currentOrThrow(sessionId);
      termination = getHardStopReason(session);
      if (termination && termination !== "max_rounds") break;

      activeStage = "司会の継続・終了判定";
      const moderatorModels = await fetchModels();
      const moderatorMessages = moderatorPrompt(session.config, session.messages ?? [], round, 0);
      const moderatorMaxTokens = session.config.mode === "economy" ? ECONOMY_TOKENS.moderatorDecision : 1800;
      ensureBudget(session, activeStage, session.config.moderatorModel, moderatorMessages, moderatorMaxTokens, moderatorModels);
      emit({ type: "message_start", speaker: "moderator", kind: "moderator_decision", cycle: session.cycleNumber, round });
      const moderatorResult = await completeChat({
        model: session.config.moderatorModel,
        messages: moderatorMessages,
        maxTokens: moderatorMaxTokens,
        jsonMode: true,
        signal,
        reasoning: structuredReasoningForModel(session.config.moderatorModel, moderatorModels),
        strictMaxTokens: session.config.mode === "economy",
      });
      let decision;
      try {
        decision = parseModeratorDecision(moderatorResult.content, moderatorResult.finishReason);
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : "司会応答を解析できませんでした。";
        const invalidMessage = addMessage({
          sessionId,
          round,
          speaker: "moderator",
          kind: "moderator_decision",
          content: moderatorResult.content,
          model: session.config.moderatorModel,
          generationId: moderatorResult.generationId,
          finishReason: moderatorResult.finishReason,
          nativeFinishReason: moderatorResult.nativeFinishReason,
          usage: moderatorResult.usage,
          citations: moderatorResult.citations,
        });
        emit({ type: "message_complete", message: invalidMessage, session: currentOrThrow(sessionId) });
        termination = "invalid_moderator_response";
        break;
      }
      const cycleRounds = round - session.cycleStartRound;
      if (cycleRounds < session.config.minRounds && decision.decision === "finish") {
        decision = {
          decision: "continue" as const,
          reason: `最小ラウンド数（${session.config.minRounds}）に達していないため継続します。司会の所見: ${decision.reason}`,
          next_instruction: decision.next_instruction || "未検討の重要な論点を1つ選び、掘り下げてください。",
        };
      }
      const decisionMessage = addMessage({
        sessionId,
        round,
        speaker: "moderator",
        kind: "moderator_decision",
        content: JSON.stringify(decision),
        model: session.config.moderatorModel,
        generationId: moderatorResult.generationId,
        finishReason: moderatorResult.finishReason,
        nativeFinishReason: moderatorResult.nativeFinishReason,
        usage: moderatorResult.usage,
        citations: moderatorResult.citations,
      });
      setCompletedRounds(sessionId, round);
      session = currentOrThrow(sessionId);
      emit({ type: "message_complete", message: decisionMessage, session });
      emit({
        type: "moderator",
        decision: decision.decision,
        reason: decision.reason,
        nextInstruction: decision.next_instruction,
      });

      const stopAfterRound = getHardStopReason(session);
      if (stopAfterRound) {
        termination = stopAfterRound;
        break;
      }
      if (decision.decision === "finish") {
        termination = "moderator_finished";
        break;
      }
    }

    termination ??= "max_rounds";
    session = currentOrThrow(sessionId);
    const elapsed = session.startedAt ? Date.now() - new Date(session.startedAt).getTime() : 0;
    const summaryAllowed =
      (termination === "moderator_finished" || termination === "max_rounds" || termination === "cost_limit") &&
      session.usage.costUsd - session.cycleStartCostUsd < session.config.maxCostUsd &&
      elapsed < session.config.maxDurationMinutes * 60_000 &&
      !session.stopRequested;
    if (summaryAllowed) {
      try {
        activeStage = "最終要約の生成";
        summaryAttempted = true;
        await generateSummary(sessionId, signal, emit);
      } catch (error) {
        if (error instanceof OpenRouterError && error.code === "aborted") {
          termination = "user_stopped";
        } else {
          errorMessage = `最終要約を生成できませんでした: ${error instanceof Error ? error.message : "不明なエラー"}`;
          emit({ type: "error", message: errorMessage });
        }
      }
    }
  } catch (error) {
    if (activePartial?.content.trim()) {
      addMessage({
        sessionId,
        round: activePartial.round,
        speaker: activePartial.speaker,
        kind: "partial",
        content: activePartial.content.trim(),
        model: activePartial.model,
      });
    }
    errorMessage = readableExecutionError(error, activeStage);
    if (error instanceof OpenRouterError) {
      termination = error.code === "aborted"
        ? "user_stopped"
        : error.code === "connection"
          ? "connection_error"
        : error.code === "timeout"
          ? "request_timeout"
          : "api_error";
    } else {
      termination = error instanceof BudgetLimitError
        ? "cost_limit"
        : signal.aborted ? "user_stopped" : "api_error";
    }
    emit({ type: "error", message: errorMessage });
  }

  if (termination === "cost_limit" && !summaryAttempted && !signal.aborted) {
    try {
      activeStage = "確保済み予算による最終要約の生成";
      summaryAttempted = true;
      await generateSummary(sessionId, signal, emit);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "不明なエラー";
      errorMessage = `${errorMessage} 最終要約も生成できませんでした: ${detail}`.trim();
      emit({ type: "error", message: errorMessage });
    }
  }

  termination ??= "api_error";
  const beforeFinish = currentOrThrow(sessionId);
  const final = finishSession(
    sessionId,
    statusFor(termination),
    termination,
    terminationDetail(beforeFinish, termination, errorMessage),
  )!;
  emit({ type: "done", session: final });
}

export async function regenerateSummary(sessionId: string) {
  const session = currentOrThrow(sessionId);
  if (session.status === "running" || session.status === "ready") {
    throw new Error("終了済みセッションだけ要約できます。");
  }
  const messages = summaryPrompt(session.config, session.messages ?? listMessages(sessionId));
  const maxTokens = summaryMaxTokens(session.config);
  const models = await fetchModels();
  ensureBudget(session, "最終要約の生成", session.config.moderatorModel, messages, maxTokens, models, false, true);
  const result = await completeChat({
    model: session.config.moderatorModel,
    messages,
    maxTokens,
    reasoning: structuredReasoningForModel(session.config.moderatorModel, models),
    strictMaxTokens: session.config.mode === "economy",
  });
  const message = addMessage({
    sessionId,
    round: session.completedRounds,
    speaker: "moderator",
    kind: "summary",
    content: result.content,
    model: session.config.moderatorModel,
    generationId: result.generationId,
    finishReason: result.finishReason,
    nativeFinishReason: result.nativeFinishReason,
    usage: result.usage,
  });
  if (result.finishReason === "length" || result.nativeFinishReason === "length" || result.nativeFinishReason === "MAX_TOKENS") {
    throw new IncompleteSummaryError("最終要約が再び出力token上限に達しました。途中の本文は履歴へ保存しましたが、最終結果としては確定していません。");
  }
  saveFinalSummary(sessionId, result.content);
  return { message, session: currentOrThrow(sessionId) };
}
