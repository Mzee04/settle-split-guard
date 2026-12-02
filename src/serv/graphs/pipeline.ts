import type { InjectionFlag } from "../../domain/injection";
import type { DecisionStep, GraphAttempt, GraphRunMeta, GraphTrace, ServOpinion, ServPacket, TokenUsage } from "../../domain/types";
import { parseServOpinion } from "../opinion";
import { serializeGraphPacket } from "../packet";
import { buildAdjudicationInput, ADJUDICATION_PAYLOAD_VERSION } from "./adjudicationPayload";
import type { GraphCall, GraphRunner } from "./client";
import { graphDefinitions, sha256 } from "./definitions";
import { GraphPipelineError, sumUsage } from "./errors";
import { applySafetyGate } from "./safetyGate";
import { localTriage, parseTriage, reconcileTriage, type Triage } from "./triage";
import { GraphSchemaError, parseGraphJson } from "./validate";

export type GraphIds = { triage: string; adjudication: string };

/** Whole-pipeline budget. Render and browsers give up long before a stuck graph would. */
export const PIPELINE_DEADLINE_MS = 165_000;
export const PER_CALL_TIMEOUT_MS = 120_000;
/** One retry per graph at most. Each retry is a paid run. */
export const MAX_ATTEMPTS_PER_GRAPH = 2;
const RETRY_DELAY_MS = 1_500;
/** Do not start a retry that cannot realistically finish. */
const MIN_TIME_FOR_RETRY_MS = 20_000;

export type PipelineOptions = {
  deadlineMs?: number;
  perCallTimeoutMs?: number;
  maxAttemptsPerGraph?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Aborts the whole run (for example when the HTTP client disconnects). */
  signal?: AbortSignal;
  injectionFlags?: InjectionFlag[];
};

export type ShardedResult = {
  /** Graph 2's opinion after the server-side safety gate. */
  opinion: ServOpinion;
  responseId: string | null;
  model: string;
  /** Usage over every attempt, failed ones included. */
  usage: TokenUsage;
  graphs: GraphRunMeta[];
  triage: Triage;
  triageCorrections: string[];
  trace: GraphTrace;
};

/**
 * Two composed SERV graphs:
 *   Graph 1 (intake + risk triage) → strict schema check → local reconciliation (ground, merge, floor) →
 *   Graph 2 (adjudication + audit) → strict schema check → final server-side safety gate.
 * The app's deterministic policy still runs afterwards (buildAudit) and keeps the more cautious verdict.
 */
export async function requestShardedOpinion(
  packet: ServPacket,
  ids: GraphIds,
  run: GraphRunner,
  options: PipelineOptions = {},
): Promise<ShardedResult> {
  if (ids.triage === ids.adjudication) throw new Error("Graph Sharding needs two different graphs.");
  const deadlineMs = options.deadlineMs ?? PIPELINE_DEADLINE_MS;
  const perCall = options.perCallTimeoutMs ?? PER_CALL_TIMEOUT_MS;
  const maxAttempts = Math.max(1, options.maxAttemptsPerGraph ?? MAX_ATTEMPTS_PER_GRAPH);
  const delay = options.retryDelayMs ?? RETRY_DELAY_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = Date.now();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException("Graph pipeline deadline reached.", "TimeoutError")), deadlineMs);
  const outer = options.signal ? AbortSignal.any([options.signal, deadline.signal]) : deadline.signal;
  const attempts: GraphAttempt[] = [];
  const graphs: GraphRunMeta[] = [];
  const remaining = () => deadlineMs - (Date.now() - started);

  async function call<T>(role: GraphAttempt["role"], graphId: string, input: unknown, parse: (text: string) => T): Promise<{ call: GraphCall; value: T; durationMs: number }> {
    const roleStarted = Date.now();
    let last: unknown = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const budget = remaining();
      if (outer.aborted || budget <= 0) throw fail(outer.reason ?? last);
      const t0 = Date.now();
      // When the leftover pipeline budget is tighter than the per-call cap, rely on
      // the deadline controller already attached to `outer`. A second
      // AbortSignal.timeout(budget) races that timer and can classify a deadline
      // abort as a provider failure.
      const signal = budget <= perCall ? outer : AbortSignal.any([outer, AbortSignal.timeout(perCall)]);
      let result: GraphCall | null = null;
      try {
        result = await run(graphId, input, { signal });
        if (!result.text.trim()) throw new GraphEmptyError();
        const value = parse(result.text);
        attempts.push(record(role, graphId, attempt, t0, result, null));
        return { call: result, value, durationMs: Date.now() - roleStarted };
      } catch (error) {
        last = error;
        attempts.push(record(role, graphId, attempt, t0, result, error));
        if (outer.aborted) throw fail(outer.reason ?? error);
        if (attempt === maxAttempts || !retryable(error) || remaining() < MIN_TIME_FOR_RETRY_MS + delay) throw fail(error);
        await sleep(delay);
      }
    }
    throw fail(last);
  }

  function fail(error: unknown): GraphPipelineError {
    if (error instanceof GraphPipelineError) return error;
    const usage = sumUsage(attempts.map((item) => item.usage));
    if (deadline.signal.aborted || remaining() <= 0) {
      return new GraphPipelineError(`The two-graph review passed its ${Math.round(deadlineMs / 1000)} s deadline.`, "deadline", [...attempts], usage, error);
    }
    if (error instanceof GraphSchemaError) return new GraphPipelineError(error.message, "schema", [...attempts], usage, error);
    if (error instanceof GraphEmptyError) return new GraphPipelineError("SERV returned an empty verdict.", "empty", [...attempts], usage, error);
    const message = error instanceof Error ? error.message : String(error);
    return new GraphPipelineError(message, "provider", [...attempts], usage, error);
  }

  try {
    const graphPacket = serializeGraphPacket(packet);
    const aliases = graphPacket.people.map((person) => person.alias);

    // Graph 1
    const triageRun = await call("triage", ids.triage, graphPacket, parseTriage);
    const local = localTriage(graphPacket);
    const { triage, corrections, rejected } = reconcileTriage(triageRun.value, local, {
      notes: graphPacket.notes,
      aliases,
      findings: graphPacket.localFindings,
    });
    graphs.push({
      role: "triage",
      graphId: ids.triage,
      responseId: triageRun.call.responseId,
      requestId: triageRun.call.requestId,
      durationMs: triageRun.durationMs,
      summary: `${triage.riskTier} → ${triage.route}${corrections.length ? ` (code corrected: ${corrections.join("; ")})` : ""}`,
    });

    // Graph 2
    const { input: graph2Input, associations } = buildAdjudicationInput(graphPacket, triage);
    const adjRun = await call("adjudication", ids.adjudication, graph2Input, (text) => {
      parseGraphJson(text, "verdict");
      return parseServOpinion(text);
    });
    const raw = adjRun.value;

    // Final server-side safety gate
    const verifiedHard = graphPacket.localFindings.filter((f) => f.hard && f.severity === "fail").map((f) => f.id);
    const { opinion, gate } = applySafetyGate(raw, {
      triage,
      notes: graphPacket.notes,
      aliases,
      localHardFailureIds: verifiedHard,
      localPacketInvalid: !local.packetValid,
      injectionFlags: options.injectionFlags ?? [],
    });
    graphs.push({
      role: "adjudication",
      graphId: ids.adjudication,
      responseId: adjRun.call.responseId,
      requestId: adjRun.call.requestId,
      durationMs: adjRun.durationMs,
      summary: `${raw.verdict} (${raw.confidencePercent}%)${gate.verdictAfter !== raw.verdict ? ` → gate ${gate.verdictAfter}` : ""}`,
    });

    const usage = sumUsage(attempts.map((item) => item.usage));
    const ladder: DecisionStep[] = [
      {
        stage: "Graph 1 triage",
        verdict: null,
        outcome: `${triageRun.value.riskTier} → ${triageRun.value.route}`,
        evidence: [
          `request ${triageRun.call.requestId ?? "n/a"}`,
          `${triageRun.value.hardFailureIds.length} hard, ${triageRun.value.warningIds.length} warning, ${triageRun.value.disputeSignals.length} dispute, ${triageRun.value.fairnessCandidates.length} fairness`,
        ],
      },
      {
        stage: "Local reconciliation",
        verdict: null,
        outcome: `${triage.riskTier} → ${triage.route}`,
        evidence: [
          ...(corrections.length ? corrections : ["no corrections"]),
          ...rejected.map((item) => `refused ${item.kind} “${item.value.slice(0, 80)}”: ${item.reason}`),
        ],
      },
      {
        stage: "Graph 2 adjudication",
        verdict: raw.verdict,
        outcome: `${raw.verdict} at ${raw.confidencePercent}%`,
        evidence: [
          `request ${adjRun.call.requestId ?? "n/a"}`,
          `input sha256 ${sha256(graph2Input).slice(0, 16)}…`,
          `${raw.disputes.length} dispute, ${raw.fairness.length} fairness, ${raw.destinationNotes.length} destination item(s)`,
        ],
      },
      {
        stage: "Final server-side safety gate",
        verdict: gate.verdictAfter,
        outcome: gate.verdictAfter === gate.verdictBefore ? `${gate.verdictAfter} (floor ${gate.floor})` : `raised ${gate.verdictBefore} → ${gate.verdictAfter}`,
        evidence: [
          ...gate.reasons,
          ...gate.restoredDisputes.map((item) => `restored dispute “${item.quote.slice(0, 80)}”`),
          ...gate.restoredFairness.map((item) => `restored fairness ${item.person}`),
          ...gate.rejectedOpinionDisputes.map((item) => `removed ungrounded dispute “${item.quote.slice(0, 80)}”`),
          ...gate.rejectedOpinionFairness.map((item) => `removed fairness for unknown ${item.person}`),
        ],
      },
    ];

    const trace: GraphTrace = {
      payloadVersion: ADJUDICATION_PAYLOAD_VERSION,
      definitions: graphDefinitions(ids),
      deadlineMs,
      elapsedMs: Date.now() - started,
      attempts,
      usageAllAttempts: usage,
      injectionFlags: options.injectionFlags ?? [],
      rawTriage: triageRun.value,
      localTriage: local,
      reconciledTriage: triage,
      corrections,
      rejectedSignals: rejected,
      associations,
      graph2InputSha256: sha256(graph2Input),
      graph2RawOpinion: raw,
      gate,
      decisionLadder: ladder,
    };

    return {
      opinion,
      responseId: adjRun.call.responseId,
      model: `graphs:${ids.triage}+${ids.adjudication}`,
      usage,
      graphs,
      triage,
      triageCorrections: corrections,
      trace,
    };
  } finally {
    clearTimeout(timer);
  }
}

class GraphEmptyError extends Error {
  constructor() {
    super("SERV returned an empty verdict.");
    this.name = "GraphEmptyError";
  }
}

function statusOf(error: unknown): number | null {
  if (!error || typeof error !== "object" || !("status" in error)) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : null;
}

/** Retry schema/empty output, 409 (regenerate), 429 and 5xx. Never 400/401/402/403/404. */
function retryable(error: unknown): boolean {
  if (error instanceof GraphSchemaError || error instanceof GraphEmptyError) return true;
  const status = statusOf(error);
  if (status !== null) return status === 409 || status === 429 || status >= 500;
  const name = error instanceof Error ? error.name : "";
  if (name === "AbortError" || name === "TimeoutError" || name === "APIUserAbortError") return false;
  return name === "APIConnectionError" || name === "APIConnectionTimeoutError";
}

function record(role: GraphAttempt["role"], graphId: string, attempt: number, t0: number, call: GraphCall | null, error: unknown): GraphAttempt {
  const name = error instanceof Error ? error.name : error ? "Error" : null;
  const status = statusOf(error);
  return {
    role,
    graphId,
    attempt,
    ok: error === null,
    error: name ? `${name}${status !== null ? ` ${status}` : ""}${error instanceof GraphSchemaError ? `: ${error.errors.slice(0, 3).join("; ")}` : ""}` : null,
    status,
    requestId: call?.requestId ?? readRequestId(error),
    responseId: call?.responseId ?? null,
    durationMs: Date.now() - t0,
    usage: call?.usage ?? null,
  };
}

function readRequestId(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const headers = (error as { headers?: unknown }).headers;
  if (headers && typeof (headers as Headers).get === "function") return (headers as Headers).get("x-openserv-request-id");
  if (headers && typeof headers === "object") {
    const value = (headers as Record<string, unknown>)["x-openserv-request-id"];
    return typeof value === "string" ? value : null;
  }
  return null;
}
