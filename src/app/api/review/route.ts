import { detectInputInjection } from "@/domain/injection";
import { normalizeInput } from "@/domain/normalize";
import { runPolicy } from "@/domain/policy";
import { explainServFailure } from "@/serv/errors";
import { buildServPacket } from "@/serv/packet";
import { buildAudit, reviewDemo } from "@/serv/review";
import { requestServOpinion } from "@/serv/client";
import { parseReviewRequest } from "@/serv/parseRequest";
import { SERV_BASE_URL, SERV_MODEL } from "@/serv/prompt";
import { clientKey, limitConfigFromEnv, MAX_REVIEW_BODY_BYTES, ReviewLimiter } from "@/serv/rateLimit";
import { servGraphRunner } from "@/serv/graphs/client";
import { graphConfigFromEnv } from "@/serv/graphs/config";
import { GraphPipelineError } from "@/serv/graphs/errors";
import { PER_CALL_TIMEOUT_MS, requestShardedOpinion } from "@/serv/graphs/pipeline";

export const runtime = "nodejs";
export const maxDuration = 180;

const limiter = new ReviewLimiter(limitConfigFromEnv());

export async function POST(request: Request) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_REVIEW_BODY_BYTES) return tooLarge();
  let text: string;
  try {
    text = await request.text();
  } catch {
    return Response.json({ error: "The body could not be read." }, { status: 400 });
  }
  if (Buffer.byteLength(text, "utf8") > MAX_REVIEW_BODY_BYTES) return tooLarge();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "The body was not JSON." }, { status: 400 });
  }
  const parsed = parseReviewRequest(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

  const key = process.env.SERV_API_KEY?.trim() ?? "";
  const live = key.length > 0 && !parsed.forceDemo;
  const admitted = limiter.admit(clientKey(request.headers), live);
  if (!admitted.ok) {
    return Response.json({ error: admitted.error }, { status: admitted.status, headers: { "retry-after": String(admitted.retryAfterSeconds) } });
  }
  try {
    if (!live) return Response.json({ audit: reviewDemo(parsed.input) });

    const requestedAt = new Date().toISOString();
    try {
      const graphConfig = graphConfigFromEnv();
      if (graphConfig.state === "error") {
        // Half a graph config is an operator error. Say so instead of silently using another path.
        return Response.json({ error: `${graphConfig.error} Fix the server settings, or review in demo mode.` }, { status: 500 });
      }
      const policy = runPolicy(parsed.input);
      const { packet } = buildServPacket(parsed.input, policy.findings);
      if (graphConfig.state === "ok") {
        // Graph Sharding: intake/triage graph → (code reconciles) → adjudication/audit graph → safety gate.
        const sharded = await requestShardedOpinion(packet, graphConfig.ids, servGraphRunner(key, PER_CALL_TIMEOUT_MS), {
          signal: request.signal,
          injectionFlags: detectInputInjection(normalizeInput(parsed.input)),
        });
        limiter.recordTokens(sharded.usage.totalTokens);
        const audit = buildAudit(parsed.input, sharded.opinion, {
          mode: "live",
          model: sharded.model,
          requestedAt,
          completedAt: new Date().toISOString(),
          responseId: sharded.responseId,
          usage: sharded.usage,
          shadowAgent: false,
          // The graph path has no provider-side prompt guard; the deterministic tripwire, quote
          // grounding and the safety gate stand in for it (see graphTrace.injectionFlags).
          promptGuard: false,
          baseURL: SERV_BASE_URL,
          graphs: sharded.graphs,
          triageCorrections: sharded.triageCorrections,
          graphTrace: sharded.trace,
        });
        return Response.json({ audit });
      }
      const result = await requestServOpinion(packet, key);
      limiter.recordTokens(result.usage?.totalTokens);
      const completedAt = new Date().toISOString();
      const audit = buildAudit(parsed.input, result.opinion, {
        mode: "live",
        model: result.model || SERV_MODEL,
        requestedAt,
        completedAt,
        responseId: result.responseId,
        usage: result.usage,
        shadowAgent: true,
        promptGuard: true,
        baseURL: SERV_BASE_URL,
      });
      return Response.json({ audit });
    } catch (error) {
      const explained = explainServFailure(error);
      if (error instanceof GraphPipelineError) {
        limiter.recordTokens(error.usage.totalTokens);
        return Response.json(
          {
            error: explained.message,
            attempts: error.attempts.map((attempt) => ({ role: attempt.role, attempt: attempt.attempt, ok: attempt.ok, error: attempt.error, requestId: attempt.requestId, durationMs: attempt.durationMs })),
            usage: error.usage,
          },
          { status: explained.status },
        );
      }
      return Response.json({ error: explained.message }, { status: explained.status });
    }
  } finally {
    admitted.release();
  }
}

function tooLarge() {
  return Response.json({ error: `The review request is larger than ${MAX_REVIEW_BODY_BYTES / 1024} KB.` }, { status: 413 });
}
