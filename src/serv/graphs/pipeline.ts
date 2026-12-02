import type { GraphRunMeta, ServPacket } from "../../domain/types";
import { serializeGraphPacket } from "../packet";
import { withServContentRetries, type LiveServResult } from "../client";
import { parseServOpinion } from "../opinion";
import type { GraphRunner } from "./client";
import { serializeAdjudicationInput } from "./adjudicationPayload";
import { localTriage, parseTriage, reconcileTriage, type Triage } from "./triage";

export type GraphIds = { triage: string; adjudication: string };

export type ShardedResult = LiveServResult & { graphs: GraphRunMeta[]; triage: Triage; triageCorrections: string[] };

/**
 * Two composed SERV graphs:
 *   Graph 1 (intake + risk triage)  → reconciled against local code →
 *   Graph 2 (adjudication + audit)  → verdict JSON (same schema as the single-call path).
 * The app's deterministic policy still runs afterwards and keeps the more cautious verdict.
 */
export async function requestShardedOpinion(
  packet: ServPacket,
  ids: GraphIds,
  run: GraphRunner,
  retry: Parameters<typeof withServContentRetries>[1] = undefined,
): Promise<ShardedResult> {
  const graphs: GraphRunMeta[] = [];
  const graphPacket = serializeGraphPacket(packet);

  const startedTriage = Date.now();
  const triageCall = await withServContentRetries(async () => {
    const call = await run(ids.triage, graphPacket);
    return { call, parsed: parseTriageRetryable(call.text) };
  }, retry);
  const local = localTriage(graphPacket);
  const { triage, corrections } = reconcileTriage(triageCall.parsed, local);
  graphs.push({
    role: "triage",
    graphId: ids.triage,
    responseId: triageCall.call.responseId,
    requestId: triageCall.call.requestId,
    durationMs: Date.now() - startedTriage,
    summary: `${triage.riskTier} → ${triage.route}${corrections.length ? ` (code corrected: ${corrections.join("; ")})` : ""}`,
  });

  const startedAdj = Date.now();
  const adj = await withServContentRetries(async () => {
    const call = await run(ids.adjudication, serializeAdjudicationInput(graphPacket, triage));
    return { call, opinion: parseServOpinion(call.text) };
  }, retry);
  graphs.push({
    role: "adjudication",
    graphId: ids.adjudication,
    responseId: adj.call.responseId,
    requestId: adj.call.requestId,
    durationMs: Date.now() - startedAdj,
    summary: `${adj.opinion.verdict} (${adj.opinion.confidencePercent}%)`,
  });

  const sum = (pick: (u: NonNullable<LiveServResult["usage"]>) => number | null) => {
    const values = [triageCall.call.usage, adj.call.usage].map((u) => (u ? pick(u) : null));
    return values.every((v) => v === null) ? null : values.reduce<number>((a, v) => a + (v ?? 0), 0);
  };
  const usage =
    triageCall.call.usage || adj.call.usage
      ? { promptTokens: sum((u) => u.promptTokens), completionTokens: sum((u) => u.completionTokens), totalTokens: sum((u) => u.totalTokens) }
      : null;

  return {
    opinion: adj.opinion,
    responseId: adj.call.responseId,
    model: `graphs:${ids.triage}+${ids.adjudication}`,
    usage,
    graphs,
    triage,
    triageCorrections: corrections,
  };
}

/** Map triage parse failures onto the retryable "did not return JSON" family. */
function parseTriageRetryable(text: string): Triage {
  try {
    return parseTriage(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/did not return JSON|non-object/.test(message)) throw new Error("SERV did not return JSON.");
    throw error;
  }
}
