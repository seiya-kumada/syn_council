export function completionChoiceFrom(value: unknown) {
  const root = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const choice = choices[0] && typeof choices[0] === "object" ? choices[0] as Record<string, unknown> : {};
  const message = choice.message && typeof choice.message === "object"
    ? choice.message as Record<string, unknown>
    : {};
  return {
    content: typeof message.content === "string" ? message.content.trim() : "",
    annotations: message.annotations,
    finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
    nativeFinishReason: typeof choice.native_finish_reason === "string" ? choice.native_finish_reason : null,
  };
}
