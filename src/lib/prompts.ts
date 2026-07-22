import type { DebateMessage, ModeratorDecision, SessionConfig, SpeakerKey } from "./types";

function clip(text: string, maxChars: number) {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 18)).trimEnd()}\n…（以降省略）`;
}

function sources(message: DebateMessage, maxSources = 4) {
  if (!message.citations.length) return "";
  return `\n参照元:\n${message.citations.slice(0, maxSources)
    .map((citation, index) => `- [出典${index + 1}] ${citation.title}: ${citation.url}`)
    .join("\n")}${message.citations.length > maxSources ? `\n- ほか${message.citations.length - maxSources}件` : ""}`;
}

type EvidenceOptions = { maxItems?: number; itemChars?: number; totalChars?: number; maxSources?: number };

export function evidenceLedger(messages: DebateMessage[], options: EvidenceOptions = {}) {
  const maxItems = options.maxItems ?? 8;
  const itemChars = options.itemChars ?? 2400;
  const totalChars = options.totalChars ?? 12000;
  const maxSources = options.maxSources ?? 4;
  const allEvidence = messages.filter((message) => message.kind === "research" || message.citations.length > 0);
  const evidence = allEvidence.slice(-maxItems);
  if (!evidence.length) return "（共有された調査結果はありません）";
  const text = evidence.map((message) => {
    const label = message.kind === "research" ? "事前調査" : `ラウンド${message.round}の検証結果`;
    const researchMeta = message.kind === "research"
      ? `\n証拠キー: ${message.researchKey || "未設定"}\n検証質問: ${message.researchQuestion || "未設定"}`
      : "";
    return `[${label}]${researchMeta}\n${clip(message.content, itemChars)}${sources(message, maxSources)}`;
  }).join("\n\n");
  const omitted = allEvidence.length - evidence.length;
  return `${omitted > 0 ? `（古い調査${omitted}件は省略）\n\n` : ""}${clip(text, totalChars)}`;
}

type TranscriptOptions = { maxItems?: number; itemChars?: number; totalChars?: number };

function transcript(config: SessionConfig, messages: DebateMessage[], options: TranscriptOptions = {}) {
  const maxItems = options.maxItems ?? 8;
  const itemChars = options.itemChars ?? 1800;
  const totalChars = options.totalChars ?? 10000;
  const relevant = messages
    .filter((message) => message.kind === "user_direction" || message.kind === "debate" || message.kind === "partial" || message.kind === "summary")
    .slice(-maxItems);
  if (!relevant.length) return "（まだ発言はありません）";
  return clip(relevant
    .map((message) => {
      if (message.kind === "user_direction") {
        return `[第${message.cycle}部・ユーザーからの追加の切り口]\n${clip(message.content, itemChars)}`;
      }
      if (message.kind === "summary") {
        return `[第${message.cycle}部・司会の結論]\n${clip(message.content, itemChars)}`;
      }
      const name = message.speaker === "a" ? config.agentA.name : config.agentB.name;
      return `[第${message.cycle}部・ラウンド${message.round}・${name}]\n${clip(message.content, itemChars)}${sources(message, 2)}`;
    })
    .join("\n\n"), totalChars);
}

function compactEvidence(messages: DebateMessage[]) {
  return evidenceLedger(messages, { maxItems: 6, itemChars: 1100, totalChars: 6000, maxSources: 2 });
}

function compactTranscript(config: SessionConfig, messages: DebateMessage[]) {
  return transcript(config, messages, { maxItems: 5, itemChars: 1200, totalChars: 5500 });
}

export function latestUserDirection(messages: DebateMessage[]) {
  return [...messages].reverse().find((message) => message.kind === "user_direction")?.content ?? "";
}

function directionLine(direction: string) {
  return direction ? `\nユーザーからの追加の切り口: ${direction}` : "";
}

export function researchPlanPrompt(config: SessionConfig, maxItems: number, catalogHints: string, direction = "", existingResearchKeys: string[] = []) {
  const today = new Date().toISOString().slice(0, 10);
  const catalogSection = catalogHints
    ? `\n\n参考として、アプリが現在のOpenRouterモデル一覧から検出した名称:\n${catalogHints}`
    : "";
  return [
    {
      role: "system" as const,
      content: `あなたは議論前の調査計画を作る中立な司会です。お題の種類を限定せず、議論開始前に事実確認が必要な前提だけを抽出してください。意見、価値判断、将来予測そのものは検索項目にしません。比較対象が複数ある場合は、対象ごとの基礎事実を漏らさないでください。確認済みの証拠キーと同じ事実は計画へ含めず、追加の切り口に必要な未確認事項だけを選んでください。

各項目には、重複検索を防ぐためのresearch_keyを「対象|確認事項|基準日」の形式で付けます。同じ事実は同じキーになるよう簡潔に正規化してください。検索可能な項目は最大${maxItems}件です。重要度の高い順に並べてください。現在日は${today}です。

questionは120文字以内、reasonは80文字以内にしてください。必ずJSONだけを返してください。形式は {"items":[{"research_key":"対象|確認事項|基準日","entity":"調査対象","question":"1回の検索で確認する具体的な質問","reason":"議論開始前に必要な理由"}]} です。事実検索が不要ならitemsを空配列にしてください。`,
    },
    {
      role: "user" as const,
      content: `お題: ${config.topic}\n議論の目的: ${config.objective || "多角的に検討し、実用的な結論へ近づく"}${directionLine(direction)}\n\n確認済みの証拠キー:\n${existingResearchKeys.length ? existingResearchKeys.map((key) => `- ${key}`).join("\n") : "（なし）"}${catalogSection}\n\n${direction ? "過去の調査を前提に、追加の切り口を検討するため新たに必要な基礎調査だけ" : "このお題に必要な基礎調査"}を計画してください。`,
    },
  ];
}

export function researchSubjectPrompt(config: SessionConfig, subject: string, question: string, openRouterCatalogEvidence: string | null, direction = "") {
  const catalogGuidance = openRouterCatalogEvidence
    ? "検索結果とOpenRouterカタログ情報を確認してから"
    : "検索結果を確認してから";
  const catalogRules = openRouterCatalogEvidence
    ? " OpenRouterカタログにモデルIDがある場合、少なくともOpenRouterで提供されている事実は確認済みとして扱い、「存在を確認できない」と書いてはいけません。"
    : "";
  const catalogSection = openRouterCatalogEvidence
    ? `\n\nOpenRouterの現在のモデル一覧との照合結果:\n${openRouterCatalogEvidence}`
    : "";
  return [
    {
      role: "system" as const,
      content: `あなたは議論開始前の事実調査担当です。このリクエストには対象を1つに限定したWeb検索結果が自動で添付されます。${catalogGuidance}、統合済みの最終報告だけを書いてください。検索前の推測、思考過程、暫定回答は一切出力しないでください。

調査対象は「${subject}」だけです。他の候補へ調査を広げないでください。製品名・モデル名の存在、提供状況、日付、価格、仕様など、議論の前提となる検証可能な事実を確認してください。固有名詞は表記揺れや類似名と混同しないでください。${catalogRules} 開発元公式サイトで確認できない情報は、その範囲を明示して「開発元公式では未確認」と書いてください。

出力は日本語で、次の見出しを使った簡潔な調査報告だけにしてください。
## 確認できた前提
## 未確認・注意事項
## 議論で参照すべき根拠`,
    },
    {
      role: "user" as const,
      content: `お題: ${config.topic}\n議論の目的: ${config.objective || "多角的に検討し、実用的な結論へ近づく"}${directionLine(direction)}\n調査対象: ${subject}\n検証する質問: ${question}${catalogSection}\n\n「${question}」に答えるため、開発元・政府・原論文などの一次資料を優先して検証してください。`,
    },
  ];
}

export function speakerSearchDecisionPrompt(
  config: SessionConfig,
  messages: DebateMessage[],
  speaker: SpeakerKey,
  round: number,
  remainingSearches: number,
) {
  const self = speaker === "a" ? config.agentA : config.agentB;
  const today = new Date().toISOString().slice(0, 10);
  const direction = latestUserDirection(messages);
  return [
    {
      role: "system" as const,
      content: `あなたは「${self.name}」の発言前ファクトチェック担当です。次の発言で使う予定の外部検証可能な事実について、共有証拠台帳だけで十分かを判定してください。意見や論理だけなら検索不要です。既存の証拠キーで確認済みの事実は重複検索しません。ただし、情報が古い、一次資料がない、出典が矛盾する、別の確認事項である場合は検索できます。

検索できるのは最大1件で、残り上限は${remainingSearches}回です。検索が必要なら最重要の未確認事実を1つ選び、research_keyを「対象|確認事項|基準日」の形式で作ってください。現在日は${today}です。検索前の主張本文は作成しないでください。

questionは160文字以内、reasonは100文字以内にしてください。必ずJSONだけを返してください。形式は {"search_needed":true または false,"research_key":"既存キーまたは新規キー","entity":"調査対象","question":"検索で確認する具体的な質問","reason":"必要または不要の理由"} です。`,
    },
    {
      role: "user" as const,
      content: `お題: ${config.topic}\n議論の目的: ${config.objective || "多角的に検討し、実用的な結論へ近づく"}${directionLine(direction)}\n役割: ${self.role}\nラウンド: ${round}\n\n共有証拠台帳（要点のみ）:\n${compactEvidence(messages)}\n\n直近の議論:\n${compactTranscript(config, messages)}\n\n次の発言前に追加検索が必要か判定してください。`,
    },
  ];
}

function lastInstruction(messages: DebateMessage[]) {
  const latestDirection = [...messages].reverse().find((message) => message.kind === "user_direction");
  const latest = [...messages].reverse().find((message) => message.kind === "moderator_decision");
  if (latestDirection && (!latest || latestDirection.sequence > latest.sequence)) {
    return `ユーザーの追加指示を優先してください: ${latestDirection.content}`;
  }
  if (!latest) return "特になし";
  try {
    const parsed = JSON.parse(latest.content) as ModeratorDecision;
    return parsed.next_instruction || "特になし";
  } catch {
    return "特になし";
  }
}

export function debatePrompt(
  config: SessionConfig,
  messages: DebateMessage[],
  speaker: SpeakerKey,
  round: number,
  webSearchRemaining = 0,
  verificationNote = "",
) {
  const self = speaker === "a" ? config.agentA : config.agentB;
  const opponent = speaker === "a" ? config.agentB : config.agentA;
  const direction = latestUserDirection(messages);
  return [
    {
      role: "system" as const,
      content: `あなたは「${self.name}」です。2者間の議論における議論役です。\n役割・立場: ${self.role}\n相手は「${opponent.name}」で、役割・立場は「${opponent.role}」です。\n\n司会ではなく議論参加者として、根拠を示しながら自分の立場を明確に述べてください。相手の主張があれば具体的に応答し、同じ内容の繰り返しを避け、新しい進展を作ってください。司会への呼びかけや、議論終了の宣言はしないでください。出力は発言本文だけにし、日本語で簡潔に記述してください。

「共有された調査結果」とその参照元は全参加者共通の根拠です。そこに確認済みと書かれた固有名詞を、モデル自身の古い知識だけで「実在しない」と否定してはいけません。共有根拠にない最新情報を断定する場合はWeb検索で確認してください。検索できない、または根拠が見つからない事項は「未確認」と明記してください。検索する場合は、検索結果を確認してから統合済みの最終発言だけを出力し、検索前の推測や暫定回答を本文に残さないでください。${webSearchRemaining > 0 ? `\n\nこの応答にはExaのWeb検索結果が1回分自動で添付されます。セッション内の残り検索上限は${webSearchRemaining}回です。添付された出典に基づいて述べてください。` : ""}`,
    },
    {
      role: "user" as const,
      content: `お題: ${config.topic}\n議論の目的: ${config.objective || "多角的に検討し、実用的な結論へ近づく"}${directionLine(direction)}\n現在のラウンド: ${round}\n司会からの次の論点: ${lastInstruction(messages)}\n発言前の確認結果: ${verificationNote || "共有証拠台帳を使用"}\n\n共有された調査結果（要点のみ）:\n${compactEvidence(messages)}\n\n直近の議論:\n${compactTranscript(config, messages)}\n\n過去の結論をそのまま繰り返さず、現在の追加の切り口に答える進展を作ってください。\n「${self.name}」として次の発言をしてください。`,
    },
  ];
}

export function moderatorPrompt(config: SessionConfig, messages: DebateMessage[], round: number, webSearchRemaining = 0) {
  const direction = latestUserDirection(messages);
  return [
    {
      role: "system" as const,
      content: `あなたは2者間の議論を管理する中立な司会です。議論には参加せず、議論が目的を達成したかだけを判定してください。共有された調査結果と参照元を共通の事実基盤として扱い、根拠に反する発言や未確認の断定があれば、その解消を次の論点に指定してください。\n\n次の場合はfinishを選びます。\n- 主要な論点が十分に検討され、結論または明確な相違点が得られた\n- 新しい情報が増えず、主張が繰り返されている\n- これ以上の継続に実用的な価値がない\n\nまだ重要な論点が未検討で、次の1ラウンドで進展が期待できる場合だけcontinueを選びます。${webSearchRemaining > 0 ? `この応答にはExaのWeb検索結果が1回分自動で添付されます。残り検索上限は${webSearchRemaining}回です。検索結果を確認し、検索前の暫定判断を出力に残さないでください。` : ""}reasonは200文字以内、next_instructionは300文字以内で、箇条書きや長い前置きを避けてください。必ずJSONオブジェクトだけを返してください。形式は {"decision":"continue または finish","reason":"判定理由","next_instruction":"継続時に次に検討すべき具体的な論点。終了時は空文字"} です。`,
    },
    {
      role: "user" as const,
      content: `お題: ${config.topic}\n議論の目的: ${config.objective || "多角的に検討し、実用的な結論へ近づく"}${directionLine(direction)}\n完了したラウンド: ${round}\nこの議論サイクルの最小ラウンド: ${config.minRounds}\nこの議論サイクルの最大ラウンド: ${config.maxRounds}\n\n共有された調査結果（要点のみ）:\n${compactEvidence(messages)}\n\n直近の議論:\n${compactTranscript(config, messages)}\n\n追加の切り口がある場合は、その問いに十分答えたかを基準に継続または終了を判定してください。`,
    },
  ];
}

export function summaryPrompt(config: SessionConfig, messages: DebateMessage[]) {
  const direction = latestUserDirection(messages);
  return [
    {
      role: "system" as const,
      content: "あなたは中立な編集者です。議論にない事実を追加せず、意思決定に使える簡潔な最終結果を日本語のMarkdownで作成してください。",
    },
    {
      role: "user" as const,
      content: `お題: ${config.topic}\n議論の目的: ${config.objective || "多角的に検討し、実用的な結論へ近づく"}${directionLine(direction)}\n\n共有された調査結果（要点のみ）:\n${evidenceLedger(messages, { maxItems: 8, itemChars: 1300, totalChars: 8500, maxSources: 2 })}\n\n議論:\n${transcript(config, messages, { maxItems: 8, itemChars: 1400, totalChars: 8500 })}\n\n${direction ? "以前の結論との違いが分かるように、追加の切り口を反映した今回の結論" : "今回の結論"}を、次の見出しを必ず使って整理してください。結論を先に示し、全体を900〜1000文字以内に収め、各見出しは要点だけを簡潔に記述してください。\n## 結論\n## 一致点\n## 相違点\n## 未解決事項\n## 次のアクション`,
    },
  ];
}
