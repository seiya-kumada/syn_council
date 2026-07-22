import "server-only";

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeSessionConfig } from "./debate";
import type {
  DebateMessage,
  SessionConfig,
  SessionRecord,
  SessionStatus,
  TerminationReason,
  Usage,
} from "./types";

type DbGlobal = typeof globalThis & {
  __synCouncilDb?: DatabaseSync;
  __synCouncilRecovered?: boolean;
  __synCouncilSchemaVersion?: number;
};

const globals = globalThis as DbGlobal;

function createDatabase() {
  const dataDir = join(process.cwd(), "data");
  mkdirSync(dataDir, { recursive: true });
  const database = new DatabaseSync(join(dataDir, "syn-council.db"));
  database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  database.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      status TEXT NOT NULL,
      termination_reason TEXT,
      error_message TEXT,
      stop_requested INTEGER NOT NULL DEFAULT 0,
      current_cycle INTEGER NOT NULL DEFAULT 1,
      cycle_start_round INTEGER NOT NULL DEFAULT 0,
      cycle_start_cost_usd REAL NOT NULL DEFAULT 0,
      completed_rounds INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      web_search_requests INTEGER NOT NULL DEFAULT 0,
      web_search_cost_usd REAL NOT NULL DEFAULT 0,
      final_summary TEXT,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      cycle_number INTEGER NOT NULL DEFAULT 1,
      round_number INTEGER NOT NULL,
      speaker TEXT NOT NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      model TEXT NOT NULL,
      generation_id TEXT,
      finish_reason TEXT,
      native_finish_reason TEXT,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      web_search_requests INTEGER NOT NULL DEFAULT 0,
      web_search_cost_usd REAL NOT NULL DEFAULT 0,
      citations_json TEXT NOT NULL DEFAULT '[]',
      research_key TEXT,
      research_question TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(session_id, sequence)
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_session_sequence
      ON messages(session_id, sequence);
  `);
  return database;
}

function ensureColumn(database: DatabaseSync, table: "sessions" | "messages", column: string, definition: string) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((item) => item.name === column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrateDatabase(database: DatabaseSync) {
  ensureColumn(database, "sessions", "web_search_requests", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "sessions", "web_search_cost_usd", "REAL NOT NULL DEFAULT 0");
  ensureColumn(database, "sessions", "error_message", "TEXT");
  ensureColumn(database, "sessions", "current_cycle", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(database, "sessions", "cycle_start_round", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "sessions", "cycle_start_cost_usd", "REAL NOT NULL DEFAULT 0");
  ensureColumn(database, "messages", "web_search_requests", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "messages", "web_search_cost_usd", "REAL NOT NULL DEFAULT 0");
  ensureColumn(database, "messages", "citations_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, "messages", "research_key", "TEXT");
  ensureColumn(database, "messages", "research_question", "TEXT");
  ensureColumn(database, "messages", "cycle_number", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(database, "messages", "finish_reason", "TEXT");
  ensureColumn(database, "messages", "native_finish_reason", "TEXT");
  database.exec(`UPDATE sessions
    SET error_message = CASE termination_reason
      WHEN 'api_error' THEN 'OpenRouter APIの呼び出し中にエラーが発生しました。詳細は当時保存されていません。'
      WHEN 'request_timeout' THEN 'OpenRouterが制限時間内に応答しなかったため停止しました。'
      WHEN 'app_interrupted' THEN 'アプリの終了または再起動により中断されました。'
      ELSE error_message
    END
    WHERE error_message IS NULL AND termination_reason IS NOT NULL`);
}

export function getDb() {
  if (!globals.__synCouncilDb) globals.__synCouncilDb = createDatabase();
  if (globals.__synCouncilSchemaVersion !== 6) {
    migrateDatabase(globals.__synCouncilDb);
    globals.__synCouncilSchemaVersion = 6;
  }
  if (!globals.__synCouncilRecovered) {
    const now = new Date().toISOString();
    globals.__synCouncilDb
      .prepare(`UPDATE sessions
        SET status = 'interrupted', termination_reason = 'app_interrupted',
            error_message = 'アプリが終了または再起動されたため、実行中のセッションを中断しました。', finished_at = ?
        WHERE status = 'running'`)
      .run(now);
    globals.__synCouncilRecovered = true;
  }
  return globals.__synCouncilDb;
}

type SessionRow = {
  id: string;
  config_json: string;
  status: SessionStatus;
  termination_reason: TerminationReason | null;
  error_message: string | null;
  stop_requested: number;
  current_cycle: number;
  cycle_start_round: number;
  cycle_start_cost_usd: number;
  completed_rounds: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  web_search_requests: number;
  web_search_cost_usd: number;
  final_summary: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

type MessageRow = {
  id: number;
  session_id: string;
  sequence: number;
  cycle_number: number;
  round_number: number;
  speaker: DebateMessage["speaker"];
  kind: DebateMessage["kind"];
  content: string;
  model: string;
  generation_id: string | null;
  finish_reason: string | null;
  native_finish_reason: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  web_search_requests: number;
  web_search_cost_usd: number;
  citations_json: string;
  research_key: string | null;
  research_question: string | null;
  created_at: string;
};

type UsageRow = Pick<SessionRow, "prompt_tokens" | "completion_tokens" | "total_tokens" | "cost_usd" | "web_search_requests" | "web_search_cost_usd">;

const usageFromRow = (row: UsageRow): Usage => ({
  promptTokens: row.prompt_tokens,
  completionTokens: row.completion_tokens,
  totalTokens: row.total_tokens,
  costUsd: row.cost_usd,
  webSearchRequests: row.web_search_requests,
  webSearchCostUsd: row.web_search_cost_usd,
});

function mapMessage(row: MessageRow): DebateMessage {
  return {
    id: row.id,
    sessionId: row.session_id,
    sequence: row.sequence,
    cycle: row.cycle_number,
    round: row.round_number,
    speaker: row.speaker,
    kind: row.kind,
    content: row.content,
    model: row.model,
    generationId: row.generation_id,
    finishReason: row.finish_reason,
    nativeFinishReason: row.native_finish_reason,
    usage: usageFromRow(row),
    citations: JSON.parse(row.citations_json) as DebateMessage["citations"],
    researchKey: row.research_key,
    researchQuestion: row.research_question,
    createdAt: row.created_at,
  };
}

function mapSession(row: SessionRow, withMessages = false): SessionRecord {
  const result: SessionRecord = {
    id: row.id,
    config: normalizeSessionConfig(JSON.parse(row.config_json)),
    status: row.status,
    terminationReason: row.termination_reason,
    errorMessage: row.error_message,
    stopRequested: Boolean(row.stop_requested),
    cycleNumber: row.current_cycle,
    cycleStartRound: row.cycle_start_round,
    cycleStartCostUsd: row.cycle_start_cost_usd,
    completedRounds: row.completed_rounds,
    usage: usageFromRow(row),
    finalSummary: row.final_summary,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
  if (withMessages) result.messages = listMessages(row.id);
  return result;
}

export function createSession(id: string, config: SessionConfig) {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO sessions (id, config_json, status, created_at)
    VALUES (?, ?, 'ready', ?)`)
    .run(id, JSON.stringify(config), now);
  db.prepare(`INSERT INTO app_settings (key, value_json, updated_at)
    VALUES ('last_session_config', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .run(JSON.stringify(config), now);
  return getSession(id, true)!;
}

export function listSessions() {
  const rows = getDb().prepare("SELECT * FROM sessions ORDER BY created_at DESC LIMIT 100").all() as SessionRow[];
  return rows.map((row) => mapSession(row));
}

export function getSession(id: string, withMessages = false) {
  const row = getDb().prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  return row ? mapSession(row, withMessages) : null;
}

export function listMessages(sessionId: string) {
  const rows = getDb()
    .prepare("SELECT * FROM messages WHERE session_id = ? ORDER BY sequence")
    .all(sessionId) as MessageRow[];
  return rows.map(mapMessage);
}

export function getLastConfig() {
  const row = getDb().prepare("SELECT value_json FROM app_settings WHERE key = 'last_session_config'").get() as
    | { value_json: string }
    | undefined;
  return row ? normalizeSessionConfig(JSON.parse(row.value_json)) : null;
}

export function startSession(id: string) {
  const now = new Date().toISOString();
  const result = getDb().prepare(`UPDATE sessions
    SET status = 'running', started_at = ?, finished_at = NULL,
        termination_reason = NULL, error_message = NULL, stop_requested = 0
    WHERE id = ? AND status = 'ready'`).run(now, id);
  return result.changes === 1;
}

export function requestStop(id: string) {
  return getDb().prepare("UPDATE sessions SET stop_requested = 1 WHERE id = ? AND status = 'running'").run(id).changes === 1;
}

export function addMessage(input: {
  sessionId: string;
  cycle?: number;
  round: number;
  speaker: DebateMessage["speaker"];
  kind: DebateMessage["kind"];
  content: string;
  model: string;
  generationId?: string | null;
  finishReason?: string | null;
  nativeFinishReason?: string | null;
  usage?: Usage;
  citations?: DebateMessage["citations"];
  researchKey?: string | null;
  researchQuestion?: string | null;
}) {
  const db = getDb();
  const usage = input.usage ?? {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    webSearchRequests: 0,
    webSearchCostUsd: 0,
  };
  const sequenceRow = db.prepare("SELECT COALESCE(MAX(sequence), 0) + 1 AS next FROM messages WHERE session_id = ?")
    .get(input.sessionId) as { next: number };
  const cycleRow = db.prepare("SELECT current_cycle FROM sessions WHERE id = ?")
    .get(input.sessionId) as { current_cycle: number } | undefined;
  if (!cycleRow) throw new Error("セッションが見つかりません。");
  const now = new Date().toISOString();
  const result = db.prepare(`INSERT INTO messages (
      session_id, sequence, cycle_number, round_number, speaker, kind, content, model, generation_id,
      finish_reason, native_finish_reason,
      prompt_tokens, completion_tokens, total_tokens, cost_usd,
      web_search_requests, web_search_cost_usd, citations_json,
      research_key, research_question, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      input.sessionId,
      sequenceRow.next,
      input.cycle ?? cycleRow.current_cycle,
      input.round,
      input.speaker,
      input.kind,
      input.content,
      input.model,
      input.generationId ?? null,
      input.finishReason ?? null,
      input.nativeFinishReason ?? null,
      usage.promptTokens,
      usage.completionTokens,
      usage.totalTokens,
      usage.costUsd,
      usage.webSearchRequests,
      usage.webSearchCostUsd,
      JSON.stringify(input.citations ?? []),
      input.researchKey ?? null,
      input.researchQuestion ?? null,
      now,
    );
  db.prepare(`UPDATE sessions SET
      prompt_tokens = prompt_tokens + ?,
      completion_tokens = completion_tokens + ?,
      total_tokens = total_tokens + ?,
      cost_usd = cost_usd + ?,
      web_search_requests = web_search_requests + ?,
      web_search_cost_usd = web_search_cost_usd + ?
    WHERE id = ?`)
    .run(
      usage.promptTokens,
      usage.completionTokens,
      usage.totalTokens,
      usage.costUsd,
      usage.webSearchRequests,
      usage.webSearchCostUsd,
      input.sessionId,
    );
  return mapMessage(db.prepare("SELECT * FROM messages WHERE id = ?").get(result.lastInsertRowid) as MessageRow);
}

export function setCompletedRounds(id: string, rounds: number) {
  getDb().prepare("UPDATE sessions SET completed_rounds = ? WHERE id = ?").run(rounds, id);
}

export function finishSession(id: string, status: SessionStatus, reason: TerminationReason, errorMessage: string | null = null) {
  getDb().prepare(`UPDATE sessions
    SET status = ?, termination_reason = ?, error_message = ?, finished_at = ?, stop_requested = 0
    WHERE id = ?`)
    .run(status, reason, errorMessage, new Date().toISOString(), id);
  return getSession(id, true);
}

export function saveFinalSummary(id: string, summary: string) {
  getDb().prepare("UPDATE sessions SET final_summary = ? WHERE id = ?").run(summary, id);
}

export function prepareContinuation(id: string, direction: string) {
  const content = direction.trim();
  if (!content) throw new Error("追加の切り口を入力してください。");
  if (content.length > 2000) throw new Error("追加の切り口は2000文字以内で入力してください。");

  const current = getSession(id);
  if (!current) throw new Error("セッションが見つかりません。");
  if (current.status !== "completed") throw new Error("結論まで完了したセッションだけ再議論できます。");

  const db = getDb();
  const nextCycle = current.cycleNumber + 1;
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = db.prepare(`UPDATE sessions SET
        status = 'ready', current_cycle = ?, cycle_start_round = completed_rounds,
        cycle_start_cost_usd = cost_usd, termination_reason = NULL, error_message = NULL,
        stop_requested = 0, final_summary = NULL, started_at = NULL, finished_at = NULL
      WHERE id = ? AND status = 'completed'`)
      .run(nextCycle, id);
    if (result.changes !== 1) throw new Error("このセッションは再開できません。");
    addMessage({
      sessionId: id,
      cycle: nextCycle,
      round: current.completedRounds,
      speaker: "user",
      kind: "user_direction",
      content,
      model: "user",
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return getSession(id, true)!;
}

export function prepareRetry(id: string) {
  const current = getSession(id);
  if (!current) throw new Error("セッションが見つかりません。");
  const retryable = new Set<TerminationReason>([
    "connection_error",
    "request_timeout",
    "api_error",
    "app_interrupted",
  ]);
  if (!current.terminationReason || !retryable.has(current.terminationReason)) {
    throw new Error("この停止理由では途中から再開できません。");
  }
  const result = getDb().prepare(`UPDATE sessions SET
      status = 'ready', termination_reason = NULL, error_message = NULL,
      stop_requested = 0, started_at = NULL, finished_at = NULL
    WHERE id = ? AND status IN ('error', 'interrupted')`)
    .run(id);
  if (result.changes !== 1) throw new Error("このセッションは途中から再開できません。");
  return getSession(id, true)!;
}

export function deleteSession(id: string) {
  const current = getSession(id);
  if (!current) return false;
  if (current.status === "running") throw new Error("実行中のセッションは削除できません。");
  return getDb().prepare("DELETE FROM sessions WHERE id = ?").run(id).changes === 1;
}
