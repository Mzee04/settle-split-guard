import type { GraphAttempt, TokenUsage } from "../../domain/types";

/**
 * A failed two-graph run. Carries every attempt (and its token use) so a failure still shows
 * what it spent. `cause` is the last underlying error, used to pick the HTTP status.
 */
export class GraphPipelineError extends Error {
  readonly attempts: GraphAttempt[];
  readonly usage: TokenUsage;
  readonly reason: "deadline" | "schema" | "provider" | "empty";
  constructor(message: string, reason: GraphPipelineError["reason"], attempts: GraphAttempt[], usage: TokenUsage, cause?: unknown) {
    super(message, { cause });
    this.name = "GraphPipelineError";
    this.reason = reason;
    this.attempts = attempts;
    this.usage = usage;
  }
}

export function sumUsage(items: (TokenUsage | null)[]): TokenUsage {
  const pick = (key: keyof TokenUsage) => {
    const values = items.map((item) => (item ? item[key] : null)).filter((value): value is number => typeof value === "number");
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  return { promptTokens: pick("promptTokens"), completionTokens: pick("completionTokens"), totalTokens: pick("totalTokens") };
}
