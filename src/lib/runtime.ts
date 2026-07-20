import "server-only";

type RuntimeGlobal = typeof globalThis & {
  __synCouncilRuns?: Map<string, AbortController>;
};

const globals = globalThis as RuntimeGlobal;

export function getRunRegistry() {
  if (!globals.__synCouncilRuns) globals.__synCouncilRuns = new Map();
  return globals.__synCouncilRuns;
}
