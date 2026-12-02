import OpenAI from "openai";
import { SERV_BASE_URL } from "../prompt";

export type GraphCall = {
  text: string;
  responseId: string | null;
  requestId: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null } | null;
};

export type GraphRunOptions = {
  /** Aborts the HTTP request (pipeline deadline or per-call timeout). */
  signal?: AbortSignal;
};

export type GraphRunner = (graphId: string, input: unknown, options?: GraphRunOptions) => Promise<GraphCall>;

/** Graph ids from the SERV console look like `gr_…`. */
export function isGraphId(value: string | undefined | null): value is string {
  return !!value && /^gr_[A-Za-z0-9_-]{4,}$/.test(value.trim());
}

/**
 * Calls a SERV graph like a model: Responses API, `model` = graph id, the JSON input
 * in `instructions`. Graphs do not stream. The run is recorded step by step in the console.
 */
export function servGraphRunner(apiKey: string, timeoutMs = 120_000): GraphRunner {
  // The SDK's own retries are off: the pipeline owns retries so every attempt is counted.
  const client = new OpenAI({ baseURL: SERV_BASE_URL, apiKey, maxRetries: 0 });
  return async (graphId, input, options) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const { data, response } = await client.responses
      .create({ model: graphId, instructions: JSON.stringify(input) }, { signal })
      .withResponse();
    const text = data.output_text ?? "";
    return {
      text,
      responseId: data.id ?? null,
      requestId: response.headers.get("x-openserv-request-id"),
      usage: data.usage
        ? {
            promptTokens: data.usage.input_tokens ?? null,
            completionTokens: data.usage.output_tokens ?? null,
            totalTokens: data.usage.total_tokens ?? null,
          }
        : null,
    };
  };
}
