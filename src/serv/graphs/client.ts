import OpenAI from "openai";
import { SERV_BASE_URL } from "../prompt";

export type GraphCall = {
  text: string;
  responseId: string | null;
  requestId: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null } | null;
};

export type GraphRunner = (graphId: string, input: unknown) => Promise<GraphCall>;

/** Graph ids from the SERV console look like `gr_…`. */
export function isGraphId(value: string | undefined | null): value is string {
  return !!value && /^gr_[A-Za-z0-9_-]{4,}$/.test(value.trim());
}

/**
 * Calls a SERV graph like a model: Responses API, `model` = graph id, the JSON input
 * in `instructions`. Graphs do not stream. The run is recorded step by step in the console.
 */
export function servGraphRunner(apiKey: string, timeoutMs = 120_000): GraphRunner {
  const client = new OpenAI({ baseURL: SERV_BASE_URL, apiKey });
  return async (graphId, input) => {
    const { data, response } = await client.responses
      .create({ model: graphId, instructions: JSON.stringify(input) }, { signal: AbortSignal.timeout(timeoutMs) })
      .withResponse();
    const text = data.output_text ?? "";
    if (!text.trim()) throw new Error("SERV returned an empty verdict.");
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
