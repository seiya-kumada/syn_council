export type SpeakerKey = "a" | "b";
export type SessionStatus =
  | "ready"
  | "running"
  | "completed"
  | "stopped"
  | "error"
  | "interrupted";

export type TerminationReason =
  | "moderator_finished"
  | "max_rounds"
  | "cost_limit"
  | "time_limit"
  | "user_stopped"
  | "api_error"
  | "connection_error"
  | "request_timeout"
  | "invalid_moderator_response"
  | "app_interrupted";

export interface AgentConfig {
  name: string;
  model: string;
  role: string;
  webSearchEnabled: boolean;
  maxWebSearches: number;
}

export interface SessionConfig {
  mode: "economy" | "thorough";
  topic: string;
  objective: string;
  firstSpeaker: SpeakerKey;
  agentA: AgentConfig;
  agentB: AgentConfig;
  moderatorModel: string;
  moderatorWebSearchEnabled: boolean;
  moderatorMaxWebSearches: number;
  minRounds: number;
  maxRounds: number;
  maxTokens: number;
  maxCostUsd: number;
  maxDurationMinutes: number;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  webSearchRequests: number;
  webSearchCostUsd: number;
}

export interface Citation {
  url: string;
  title: string;
}

export interface DebateMessage {
  id: number;
  sessionId: string;
  sequence: number;
  cycle: number;
  round: number;
  speaker: "a" | "b" | "moderator" | "user";
  kind: "user_direction" | "research_plan" | "research_decision" | "research" | "debate" | "moderator_decision" | "summary" | "partial";
  content: string;
  model: string;
  generationId: string | null;
  finishReason: string | null;
  nativeFinishReason: string | null;
  usage: Usage;
  citations: Citation[];
  researchKey?: string | null;
  researchQuestion?: string | null;
  createdAt: string;
}

export interface SessionRecord {
  id: string;
  config: SessionConfig;
  status: SessionStatus;
  terminationReason: TerminationReason | null;
  errorMessage: string | null;
  stopRequested: boolean;
  cycleNumber: number;
  cycleStartRound: number;
  cycleStartCostUsd: number;
  completedRounds: number;
  usage: Usage;
  finalSummary: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  messages?: DebateMessage[];
}

export interface ModeratorDecision {
  decision: "continue" | "finish";
  reason: string;
  next_instruction: string;
}

export interface OpenRouterModel {
  id: string;
  name: string;
  contextLength: number | null;
  promptPrice: string | null;
  completionPrice: string | null;
  webSearchPrice: string | null;
  supportedParameters: string[];
}
