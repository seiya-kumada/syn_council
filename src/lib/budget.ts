import type { OpenRouterModel } from "./types";

export function estimateChatCost(input: {
  modelId: string;
  messages: Array<{ content: string }>;
  maxTokens: number;
  models: OpenRouterModel[];
  webSearch?: boolean;
}) {
  const model = input.models.find((item) => item.id === input.modelId);
  const promptPrice = Number(model?.promptPrice);
  const completionPrice = Number(model?.completionPrice);
  const promptCharacters = input.messages.reduce((total, message) => total + message.content.length, 0);
  const estimatedPromptTokens = Math.ceil(promptCharacters / 3) + (input.webSearch ? 8_000 : 0);
  if (!Number.isFinite(promptPrice) || !Number.isFinite(completionPrice)) {
    return (input.webSearch ? 0.005 : 0) + 0.02;
  }
  const modelCost = estimatedPromptTokens * promptPrice + input.maxTokens * completionPrice;
  return Math.max(0.002, modelCost * 1.2 + (input.webSearch ? 0.005 : 0));
}
