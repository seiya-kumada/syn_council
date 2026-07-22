"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/field";
import { terminationLabels } from "@/lib/debate";
import type {
  AgentConfig,
  DebateMessage,
  ModeratorDecision,
  OpenRouterModel,
  SessionConfig,
  SessionRecord,
} from "@/lib/types";

const defaultConfig: SessionConfig = {
  mode: "economy",
  topic: "",
  objective: "",
  firstSpeaker: "a",
  agentA: {
    name: "AI A",
    model: "",
    role: "提案の利点と実現方法を具体的に論じる",
    webSearchEnabled: false,
    maxWebSearches: 3,
  },
  agentB: {
    name: "AI B",
    model: "",
    role: "リスクや反例を検討し、改善案を提示する",
    webSearchEnabled: false,
    maxWebSearches: 3,
  },
  moderatorModel: "",
  moderatorWebSearchEnabled: true,
  moderatorMaxWebSearches: 3,
  minRounds: 1,
  maxRounds: 2,
  maxTokens: 1000,
  maxCostUsd: 1,
  maxDurationMinutes: 30,
};

type SetupStatus = { configured: boolean; verified?: boolean; keyInfo?: { label: string; limit: number | null; limitRemaining: number | null; usage: number | null; isFreeTier: boolean } };
type LiveMessage = { speaker: "a" | "b" | "moderator"; kind: DebateMessage["kind"]; cycle: number; round: number; content: string };

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || `リクエストに失敗しました (${response.status})`);
  return body;
}

function money(value: number) {
  return `$${value.toFixed(value < 0.01 ? 5 : 3)}`;
}

function modelPrice(model: OpenRouterModel | undefined) {
  if (!model) return "";
  const prompt = model.promptPrice ? Number(model.promptPrice) * 1_000_000 : NaN;
  const completion = model.completionPrice ? Number(model.completionPrice) * 1_000_000 : NaN;
  if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return "料金情報なし";
  return `入力 ${money(prompt)} / 出力 ${money(completion)}（100万token）`;
}

function SetupPanel({ onReady }: { onReady: (status: SetupStatus) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const status = await jsonFetch<SetupStatus>("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: key }),
      });
      setKey("");
      onReady(status);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "APIキーを保存できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="setup-shell">
      <section className="setup-card">
        <div className="brand-mark">SC</div>
        <p className="eyebrow">LOCAL AI COUNCIL</p>
        <h1>SynCouncilを始める</h1>
        <p className="lead">最初にOpenRouterのAPIキーを設定します。キーはこのPCのサーバー側だけに保存され、ブラウザや議論履歴には記録されません。</p>
        <ol className="setup-steps">
          <li><span>1</span><div><strong>OpenRouterへ登録</strong><p>公式サイトでログインまたはアカウントを作成します。</p></div></li>
          <li><span>2</span><div><strong>APIキーを発行</strong><p>用途名を「SynCouncil」にし、少額の利用上限を設定することを推奨します。</p></div></li>
          <li><span>3</span><div><strong>キーを貼り付け</strong><p>接続確認に成功したキーだけを <code>.env.local</code> に保存します。</p></div></li>
        </ol>
        <div className="setup-links">
          <a className="button button-secondary" href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">OpenRouterでキーを作成 ↗</a>
          <a href="https://openrouter.ai/settings/credits" target="_blank" rel="noreferrer">クレジットを確認 ↗</a>
        </div>
        <form onSubmit={save} className="key-form">
          <Field label="OpenRouter APIキー" hint="入力値は接続確認とローカル保存にだけ使用します。">
            <Input type="password" value={key} onChange={(event) => setKey(event.target.value)} placeholder="sk-or-v1-…" autoComplete="off" required />
          </Field>
          {error && <p className="alert alert-error">{error}</p>}
          <Button type="submit" disabled={busy || !key.trim()}>{busy ? "接続を確認中…" : "接続確認して保存"}</Button>
        </form>
      </section>
    </main>
  );
}

function MessageCard({ message, config, live = false }: { message: DebateMessage | LiveMessage; config: SessionConfig; live?: boolean }) {
  const speakerName = message.speaker === "a" ? config.agentA.name : message.speaker === "b" ? config.agentB.name : message.speaker === "user" ? "あなた" : "司会";
  const name = message.kind === "user_direction"
    ? "追加の切り口"
    : message.kind === "summary"
      ? "司会の結論"
      : message.kind === "research_plan"
    ? "司会の調査計画"
    : message.kind === "research"
      ? `事実確認（${speakerName}）`
      : speakerName;
  const cycleLabel = `第${message.cycle}部`;
  const roundLabel = message.kind === "user_direction"
    ? `${cycleLabel}を開始`
    : message.kind === "research_plan"
    ? `${cycleLabel} · 議論前の検索判断`
    : message.kind === "research"
      ? `${cycleLabel} · ${message.round === 0 ? "議論前の前提確認" : `ラウンド ${message.round}の発言前確認`}`
      : `${cycleLabel} · ラウンド ${message.round}`;
  const content = message.kind === "moderator_decision" && !live
    ? (() => {
        try {
          const decision = JSON.parse(message.content) as ModeratorDecision;
          return `${decision.decision === "finish" ? "終了" : "継続"}: ${decision.reason}${decision.next_instruction ? `\n次の論点: ${decision.next_instruction}` : ""}`;
        } catch { return message.content; }
      })()
    : message.content;
  return (
    <article className={`message message-${message.speaker} ${message.kind === "moderator_decision" ? "message-decision" : ""} ${message.kind === "research" || message.kind === "research_plan" ? "message-research" : ""}`}>
      <header>
        <span className="avatar">{message.speaker === "moderator" ? "M" : message.speaker === "user" ? "U" : message.speaker.toUpperCase()}</span>
        <div><strong>{name}</strong><small>{roundLabel}{live ? message.kind === "research" ? " · 検索中" : message.kind === "research_plan" ? " · 計画中" : " · 生成中" : ""}</small></div>
        {"usage" in message && <div className="message-meta">
          {message.usage.webSearchRequests > 0 && <span className="search-badge">検索 {message.usage.webSearchRequests}回</span>}
          {message.finishReason === "length" && <span className="finish-badge">token上限</span>}
          {message.finishReason === "content_filter" && <span className="finish-badge">内容制限</span>}
          <span className="message-cost">{money(message.usage.costUsd)}</span>
        </div>}
      </header>
      <div className="message-body">{content || <span className="cursor">●</span>}</div>
      {"citations" in message && message.citations.length > 0 && (
        <footer className="citations">
          <strong>参照元</strong>
          <div>{message.citations.map((citation, index) => (
            <a key={`${citation.url}-${index}`} href={citation.url} target="_blank" rel="noreferrer">{index + 1}. {citation.title} ↗</a>
          ))}</div>
        </footer>
      )}
    </article>
  );
}

function App() {
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [models, setModels] = useState<OpenRouterModel[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [current, setCurrent] = useState<SessionRecord | null>(null);
  const [config, setConfig] = useState<SessionConfig>(defaultConfig);
  const [live, setLive] = useState<LiveMessage | null>(null);
  const [running, setRunning] = useState(false);
  const [busySummary, setBusySummary] = useState(false);
  const [continuationText, setContinuationText] = useState("");
  const [busyContinuation, setBusyContinuation] = useState(false);
  const [error, setError] = useState("");
  const [modelsError, setModelsError] = useState("");
  const [elapsedNow, setElapsedNow] = useState(Date.now());

  const loadSessions = useCallback(async () => {
    const data = await jsonFetch<{ sessions: SessionRecord[]; lastConfig: SessionConfig | null }>("/api/sessions");
    setSessions(data.sessions);
    if (data.lastConfig) setConfig(data.lastConfig);
  }, []);

  const loadModels = useCallback(async () => {
    setModelsError("");
    try {
      const data = await jsonFetch<{ models: OpenRouterModel[] }>("/api/models");
      setModels(data.models.sort((a, b) => a.name.localeCompare(b.name)));
    } catch (reason) {
      setModelsError(reason instanceof Error ? reason.message : "モデルを取得できませんでした。");
    }
  }, []);

  useEffect(() => {
    void jsonFetch<SetupStatus>("/api/setup")
      .then(setSetup)
      .catch((reason) => setError(reason instanceof Error ? reason.message : "初期化に失敗しました。"));
  }, []);

  useEffect(() => {
    if (!setup?.configured) return;
    void Promise.all([loadSessions(), loadModels()]).catch((reason) => setError(reason instanceof Error ? reason.message : "データを読み込めませんでした。"));
  }, [setup?.configured, loadModels, loadSessions]);

  useEffect(() => {
    const timer = setInterval(() => setElapsedNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const modelMap = useMemo(() => new Map(models.map((model) => [model.id, model])), [models]);
  const currentCycleMessages = useMemo(
    () => (current?.messages ?? []).filter((message) => message.cycle === current?.cycleNumber),
    [current?.messages, current?.cycleNumber],
  );
  const cycleUsage = useMemo(() => currentCycleMessages.reduce((total, message) => ({
    promptTokens: total.promptTokens + message.usage.promptTokens,
    completionTokens: total.completionTokens + message.usage.completionTokens,
    totalTokens: total.totalTokens + message.usage.totalTokens,
    costUsd: total.costUsd + message.usage.costUsd,
    webSearchRequests: total.webSearchRequests + message.usage.webSearchRequests,
    webSearchCostUsd: total.webSearchCostUsd + message.usage.webSearchCostUsd,
  }), { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, webSearchRequests: 0, webSearchCostUsd: 0 }), [currentCycleMessages]);
  const costBySpeaker = useMemo(() => {
    const result = { a: 0, b: 0, moderator: 0 };
    for (const message of currentCycleMessages) {
      if (message.speaker !== "user") result[message.speaker] += message.usage.costUsd;
    }
    return result;
  }, [currentCycleMessages]);
  const elapsed = current?.startedAt
    ? Math.max(0, ((current.finishedAt ? new Date(current.finishedAt).getTime() : elapsedNow) - new Date(current.startedAt).getTime()) / 1000)
    : 0;

  async function openSession(id: string) {
    if (running) return;
    setError("");
    try {
      const data = await jsonFetch<{ session: SessionRecord }>(`/api/sessions/${id}`);
      setCurrent(data.session);
      setConfig(data.session.config);
      setContinuationText("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "セッションを開けませんでした。");
    }
  }

  async function consumeRun(id: string) {
    setRunning(true);
    setLive(null);
    try {
      const response = await fetch(`/api/sessions/${id}/run`, { method: "POST" });
      if (!response.ok || !response.body) {
        const body = await response.json() as { error?: string };
        throw new Error(body.error || "議論を開始できませんでした。");
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const raw of events) {
          const line = raw.split(/\r?\n/).find((item) => item.startsWith("data:"));
          if (!line) continue;
          const event = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
          if (event.type === "message_start") {
            setLive({ speaker: event.speaker as LiveMessage["speaker"], kind: event.kind as LiveMessage["kind"], cycle: event.cycle as number, round: event.round as number, content: "" });
          } else if (event.type === "message_delta") {
            setLive((value) => value ? { ...value, content: value.content + String(event.text) } : value);
          } else if (event.type === "message_complete") {
            setLive(null);
            setCurrent(event.session as unknown as SessionRecord);
          } else if (event.type === "state" || event.type === "done") {
            setCurrent(event.session as unknown as SessionRecord);
          } else if (event.type === "error") {
            setError(String(event.message));
          }
        }
        if (done) break;
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "議論の実行に失敗しました。");
    } finally {
      setRunning(false);
      setLive(null);
      await loadSessions();
      try {
        const data = await jsonFetch<{ session: SessionRecord }>(`/api/sessions/${id}`);
        setCurrent(data.session);
      } catch { /* 一覧更新済み */ }
    }
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const data = await jsonFetch<{ session: SessionRecord }>("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      setCurrent(data.session);
      setContinuationText("");
      setSessions((value) => [data.session, ...value]);
      await consumeRun(data.session.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "議論を開始できませんでした。");
    }
  }

  async function stop() {
    if (!current) return;
    setError("");
    try {
      await jsonFetch(`/api/sessions/${current.id}/stop`, { method: "POST" });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "停止要求に失敗しました。");
    }
  }

  async function remove() {
    if (!current || running || !confirm("このセッションと全履歴を削除しますか？")) return;
    try {
      await jsonFetch(`/api/sessions/${current.id}`, { method: "DELETE" });
      setSessions((value) => value.filter((session) => session.id !== current.id));
      setCurrent(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "削除できませんでした。");
    }
  }

  async function summarize() {
    if (!current || !confirm("追加料金が発生する可能性があります。要約を生成しますか？")) return;
    setBusySummary(true);
    setError("");
    try {
      const data = await jsonFetch<{ session: SessionRecord }>(`/api/sessions/${current.id}/summary`, { method: "POST" });
      setCurrent(data.session);
      await loadSessions();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "要約を生成できませんでした。");
    } finally {
      setBusySummary(false);
      try {
        const data = await jsonFetch<{ session: SessionRecord }>(`/api/sessions/${current.id}`);
        setCurrent(data.session);
      } catch { /* エラー表示を優先 */ }
    }
  }

  async function retryFromFailure() {
    if (!current) return;
    setError("");
    try {
      const data = await jsonFetch<{ session: SessionRecord }>(`/api/sessions/${current.id}/retry`, { method: "POST" });
      setCurrent(data.session);
      await consumeRun(data.session.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "途中から再開できませんでした。");
    }
  }

  async function continueWithDirection(event: FormEvent) {
    event.preventDefault();
    if (!current || !continuationText.trim()) return;
    setBusyContinuation(true);
    setError("");
    try {
      const data = await jsonFetch<{ session: SessionRecord }>(`/api/sessions/${current.id}/continue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: continuationText }),
      });
      setCurrent(data.session);
      setContinuationText("");
      await consumeRun(data.session.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "再議論を開始できませんでした。");
    } finally {
      setBusyContinuation(false);
    }
  }

  function updateAgent<Key extends keyof AgentConfig>(key: "agentA" | "agentB", field: Key, value: AgentConfig[Key]) {
    setConfig((currentConfig) => ({ ...currentConfig, [key]: { ...currentConfig[key], [field]: value } }));
  }

  if (!setup) return <main className="loading-screen">SynCouncilを準備しています…</main>;
  if (!setup.configured) return <SetupPanel onReady={setSetup} />;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark small">SC</span><div><strong>SynCouncil</strong><small>LOCAL AI COUNCIL</small></div></div>
        <div className="connection"><span className="status-dot" />OpenRouter 接続設定済み</div>
      </header>

      {error && <div className="global-alert"><span>{error}</span><button onClick={() => setError("")}>×</button></div>}

      <div className="workspace">
        <aside className="config-panel">
          <div className="panel-heading"><div><p className="eyebrow">SESSION SETUP</p><h2>議論を設定</h2></div><span className="model-count">{models.length} models</span></div>
          {modelsError && <div className="alert alert-error">{modelsError}<Button variant="ghost" onClick={() => void loadModels()}>再取得</Button></div>}
          <form onSubmit={start} className="config-form">
            <Field label="進行モード">
              <select className="input" value={config.mode} onChange={(event) => {
                const mode = event.target.value === "thorough" ? "thorough" : "economy";
                setConfig((currentConfig) => mode === "economy"
                  ? { ...currentConfig, mode, minRounds: Math.min(currentConfig.minRounds, 1), maxRounds: Math.min(currentConfig.maxRounds, 2), maxTokens: Math.min(currentConfig.maxTokens, 1000) }
                  : { ...currentConfig, mode });
              }} disabled={running}>
                <option value="economy">低コスト（推奨）</option>
                <option value="thorough">詳細</option>
              </select>
            </Field>
            <p className="cost-note">低コストモードでは検索を司会モデルへ集約し、議論役へ渡す履歴と用途別token数を圧縮します。</p>
            <Field label="お題">
              <Textarea rows={3} value={config.topic} onChange={(event) => setConfig({ ...config, topic: event.target.value })} placeholder="議論してほしい問いを入力" required disabled={running} />
            </Field>
            <Field label="議論の目的（任意）">
              <Input value={config.objective} onChange={(event) => setConfig({ ...config, objective: event.target.value })} placeholder="例：実装方針を1つ選ぶ" disabled={running} />
            </Field>

            <section className={`agent-config agent-a ${config.firstSpeaker === "a" ? "first" : ""}`}>
              <div className="agent-title"><span className="avatar">A</span><strong>議論役 A</strong><label className="first-radio"><input type="radio" name="first" checked={config.firstSpeaker === "a"} onChange={() => setConfig({ ...config, firstSpeaker: "a" })} disabled={running} /> 先攻</label></div>
              <Input value={config.agentA.name} onChange={(event) => updateAgent("agentA", "name", event.target.value)} placeholder="表示名" disabled={running} />
              <Input list="model-list" value={config.agentA.model} onChange={(event) => updateAgent("agentA", "model", event.target.value)} placeholder="OpenRouterモデルID" required disabled={running} />
              <small className="price-hint">{modelPrice(modelMap.get(config.agentA.model))}</small>
              <Textarea rows={2} value={config.agentA.role} onChange={(event) => updateAgent("agentA", "role", event.target.value)} placeholder="役割・立場" disabled={running} />
              <div className="web-search-control">
                <label><input type="checkbox" checked={Boolean(config.agentA.webSearchEnabled)} onChange={(event) => updateAgent("agentA", "webSearchEnabled", event.target.checked)} disabled={running} /> Web検索を許可</label>
                {config.agentA.webSearchEnabled && (config.mode === "economy"
                  ? <span>上限 1回</span>
                  : <label>上限 <Input type="number" min={1} max={20} value={config.agentA.maxWebSearches ?? 3} onChange={(event) => updateAgent("agentA", "maxWebSearches", Number(event.target.value))} disabled={running} /> 回</label>)}
              </div>
            </section>

            <section className={`agent-config agent-b ${config.firstSpeaker === "b" ? "first" : ""}`}>
              <div className="agent-title"><span className="avatar">B</span><strong>議論役 B</strong><label className="first-radio"><input type="radio" name="first" checked={config.firstSpeaker === "b"} onChange={() => setConfig({ ...config, firstSpeaker: "b" })} disabled={running} /> 先攻</label></div>
              <Input value={config.agentB.name} onChange={(event) => updateAgent("agentB", "name", event.target.value)} placeholder="表示名" disabled={running} />
              <Input list="model-list" value={config.agentB.model} onChange={(event) => updateAgent("agentB", "model", event.target.value)} placeholder="OpenRouterモデルID" required disabled={running} />
              <small className="price-hint">{modelPrice(modelMap.get(config.agentB.model))}</small>
              <Textarea rows={2} value={config.agentB.role} onChange={(event) => updateAgent("agentB", "role", event.target.value)} placeholder="役割・立場" disabled={running} />
              <div className="web-search-control">
                <label><input type="checkbox" checked={Boolean(config.agentB.webSearchEnabled)} onChange={(event) => updateAgent("agentB", "webSearchEnabled", event.target.checked)} disabled={running} /> Web検索を許可</label>
                {config.agentB.webSearchEnabled && (config.mode === "economy"
                  ? <span>上限 1回</span>
                  : <label>上限 <Input type="number" min={1} max={20} value={config.agentB.maxWebSearches ?? 3} onChange={(event) => updateAgent("agentB", "maxWebSearches", Number(event.target.value))} disabled={running} /> 回</label>)}
              </div>
            </section>

            <section className="agent-config moderator-config">
              <div className="agent-title"><span className="avatar">M</span><strong>司会</strong></div>
              <Input list="model-list" value={config.moderatorModel} onChange={(event) => setConfig({ ...config, moderatorModel: event.target.value })} placeholder="OpenRouterモデルID" required disabled={running} />
              <small className="price-hint">{modelPrice(modelMap.get(config.moderatorModel))}</small>
              <div className="web-search-control">
                <label><input type="checkbox" checked={Boolean(config.moderatorWebSearchEnabled)} onChange={(event) => setConfig({ ...config, moderatorWebSearchEnabled: event.target.checked })} disabled={running} /> Web検索を許可</label>
                {config.moderatorWebSearchEnabled && (config.mode === "economy"
                  ? <span>上限 最大{Math.min(config.moderatorMaxWebSearches ?? 3, 3)}回</span>
                  : <label>上限 <Input type="number" min={1} max={20} value={config.moderatorMaxWebSearches ?? 2} onChange={(event) => setConfig({ ...config, moderatorMaxWebSearches: Number(event.target.value) })} disabled={running} /> 回</label>)}
              </div>
            </section>

            <datalist id="model-list">{models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</datalist>

            <div className="limit-grid">
              <Field label="最小ラウンド"><Input type="number" min={1} max={config.mode === "economy" ? 2 : 20} value={config.minRounds} onChange={(event) => setConfig({ ...config, minRounds: Number(event.target.value) })} disabled={running} /></Field>
              <Field label="最大ラウンド"><Input type="number" min={1} max={config.mode === "economy" ? 2 : 50} value={config.maxRounds} onChange={(event) => setConfig({ ...config, maxRounds: Number(event.target.value) })} disabled={running} /></Field>
              <Field label="料金上限 USD"><Input type="number" min="0.01" max="1000" step="0.01" value={config.maxCostUsd} onChange={(event) => setConfig({ ...config, maxCostUsd: Number(event.target.value) })} disabled={running} /></Field>
              <Field label="最大時間（分）"><Input type="number" min={1} max={240} value={config.maxDurationMinutes} onChange={(event) => setConfig({ ...config, maxDurationMinutes: Number(event.target.value) })} disabled={running} /></Field>
              <Field label="1発言のtoken上限"><Input type="number" min={100} max={config.mode === "economy" ? 1000 : 8000} step={100} value={config.maxTokens} onChange={(event) => setConfig({ ...config, maxTokens: Number(event.target.value) })} disabled={running} /></Field>
            </div>
            <p className="cost-note">低コストモードでは料金上限の20%を最終要約用に確保します。料金は応答完了後に確定するため、最後の1回で上限を少額超える場合があります。</p>
            <p className="cost-note">司会が最初に基礎調査を行います。A/Bが追加確認を求めた場合も、低コストモードでは司会モデルが検索します。Exa検索は1回 $0.005です。</p>
            {running
              ? <Button type="button" variant="danger" onClick={() => void stop()}>強制終了</Button>
              : <Button type="submit" disabled={!models.length}>議論を開始</Button>}
          </form>
        </aside>

        <section className="conversation-panel">
          <header className="conversation-header">
            <div><p className="eyebrow">COUNCIL FLOOR</p><h2>{current?.config.topic || "新しい議論"}</h2></div>
            {current && <span className={`status-badge status-${current.status}`}>第{current.cycleNumber}部 · {current.status === "running" ? "議論中" : current.status === "ready" ? "準備中" : "終了"}</span>}
          </header>
          {current?.terminationReason && !running && (
            <section className={`stop-notice stop-notice-${current.status}`} role="status">
              <strong>議論を終了しました：{terminationLabels[current.terminationReason]}</strong>
              <p>{current.errorMessage || "セッションが終了しました。"}</p>
            </section>
          )}
          <div className="messages">
            {!current && <div className="empty-state"><div className="empty-orbit"><span>A</span><span>M</span><span>B</span></div><h3>議題を設定して会議を始めましょう</h3><p>2つのAIが交互に議論し、司会AIが適切な終了点を判断します。</p></div>}
            {current?.messages?.filter((message) => message.kind !== "research_decision").map((message) => <MessageCard key={message.id} message={message} config={current.config} />)}
            {live && current && <MessageCard message={live} config={current.config} live />}
          </div>
          {current?.status === "completed" && !running && (
            <form className="continuation-panel" onSubmit={continueWithDirection}>
              <div><strong>別の切り口で再議論</strong><p>これまでの議論・結論・検索結果を引き継ぎ、不足する事実だけを追加検索します。</p></div>
              <Textarea rows={2} maxLength={2000} value={continuationText} onChange={(event) => setContinuationText(event.target.value)} placeholder="例：費用ではなく、安全性と運用負荷の観点から再検討して" disabled={busyContinuation} required />
              <Button type="submit" disabled={busyContinuation || !continuationText.trim()}>{busyContinuation ? "再議論を準備中…" : "この切り口で再議論"}</Button>
            </form>
          )}
          {current?.status === "ready" && !running && (
            <footer className="conversation-actions"><Button onClick={() => void consumeRun(current.id)}>議論を再開</Button></footer>
          )}
          {current && !running && current.status !== "ready" && (
            <footer className="conversation-actions">
              {(current.status === "error" || current.status === "interrupted") && current.terminationReason && ["connection_error", "request_timeout", "api_error", "app_interrupted"].includes(current.terminationReason) && (
                <Button onClick={() => void retryFromFailure()}>途中から再開</Button>
              )}
              {!current.finalSummary && <Button variant="secondary" disabled={busySummary} onClick={() => void summarize()}>{busySummary ? "要約中…" : "要約を生成"}</Button>}
              <Button variant="ghost" onClick={() => { setCurrent(null); setConfig({ ...config, topic: "", objective: "" }); }}>新規セッション</Button>
              <Button variant="ghost" onClick={() => void remove()}>履歴を削除</Button>
            </footer>
          )}
        </section>

        <aside className="insights-panel">
          <section className="metrics-card">
            <p className="eyebrow">LIVE METER</p><h2>利用状況</h2>
            <div className="cost-total"><span>今回の料金</span><strong>{money(cycleUsage.costUsd)}</strong><small>/ {money(current?.config.maxCostUsd ?? config.maxCostUsd)} · 累計 {money(current?.usage.costUsd ?? 0)}</small></div>
            <div className="progress"><span style={{ width: `${Math.min(100, (cycleUsage.costUsd / (current?.config.maxCostUsd ?? config.maxCostUsd)) * 100)}%` }} /></div>
            <dl className="metrics-grid">
              <div><dt>今回のラウンド</dt><dd>{current ? current.completedRounds - current.cycleStartRound : 0}<small> / {current?.config.maxRounds ?? config.maxRounds}</small></dd></div>
              <div><dt>経過時間</dt><dd>{Math.floor(elapsed / 60)}:{String(Math.floor(elapsed % 60)).padStart(2, "0")}</dd></div>
              <div><dt>入力token</dt><dd>{cycleUsage.promptTokens.toLocaleString()}</dd></div>
              <div><dt>出力token</dt><dd>{cycleUsage.completionTokens.toLocaleString()}</dd></div>
              <div><dt>Web検索</dt><dd>{cycleUsage.webSearchRequests}<small> 回</small></dd></div>
              <div><dt>検索料金</dt><dd>{money(cycleUsage.webSearchCostUsd)}</dd></div>
            </dl>
            <div className="cost-breakdown">
              <div><span>{current?.config.agentA.name ?? "AI A"}</span><strong>{money(costBySpeaker.a)} · 検索 {currentCycleMessages.filter((item) => item.speaker === "a").reduce((sum, item) => sum + (item.usage.webSearchRequests ?? 0), 0)}回</strong></div>
              <div><span>{current?.config.agentB.name ?? "AI B"}</span><strong>{money(costBySpeaker.b)} · 検索 {currentCycleMessages.filter((item) => item.speaker === "b").reduce((sum, item) => sum + (item.usage.webSearchRequests ?? 0), 0)}回</strong></div>
              <div><span>司会</span><strong>{money(costBySpeaker.moderator)} · 検索 {currentCycleMessages.filter((item) => item.speaker === "moderator").reduce((sum, item) => sum + (item.usage.webSearchRequests ?? 0), 0)}回</strong></div>
            </div>
            {current?.terminationReason && <div className="termination">
              <span>終了理由</span>
              <strong>{terminationLabels[current.terminationReason]}</strong>
              {current.errorMessage && <p>{current.errorMessage}</p>}
            </div>}
          </section>

          <section className="history-card">
            <div className="history-heading"><div><p className="eyebrow">ARCHIVE</p><h2>履歴</h2></div><span>{sessions.length}</span></div>
            <div className="history-list">
              {!sessions.length && <p className="muted">まだ履歴はありません。</p>}
              {sessions.map((session) => (
                <button key={session.id} className={current?.id === session.id ? "active" : ""} onClick={() => void openSession(session.id)} disabled={running}>
                  <strong>{session.config.topic}</strong>
                  <span>{new Date(session.createdAt).toLocaleString("ja-JP")} · 第{session.cycleNumber}部 · {money(session.usage.costUsd)}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </main>
  );
}

export default App;
