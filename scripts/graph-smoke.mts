// Live end-to-end check of the two composed SERV graphs on the three built-in samples.
// Needs SERV_API_KEY, SERV_GRAPH_TRIAGE_ID and SERV_GRAPH_ADJUDICATION_ID in the env.
// Run: set -a; . ./.env.local; set +a; npx tsx scripts/graph-smoke.mts [--out docs/proof/graph-smoke.json]
import { writeFileSync } from "node:fs";
import { detectInputInjection } from "../src/domain/injection";
import { normalizeInput } from "../src/domain/normalize";
import { runPolicy } from "../src/domain/policy";
import { CLEAN_REVIEW, LEAK_REVIEW, LISBON_REVIEW } from "../src/domain/sample";
import { servGraphRunner } from "../src/serv/graphs/client";
import { graphConfigFromEnv } from "../src/serv/graphs/config";
import { GraphPipelineError } from "../src/serv/graphs/errors";
import { PER_CALL_TIMEOUT_MS, requestShardedOpinion } from "../src/serv/graphs/pipeline";
import { buildServPacket } from "../src/serv/packet";
import { buildAudit } from "../src/serv/review";
import { SERV_BASE_URL } from "../src/serv/prompt";

const key = process.env.SERV_API_KEY?.trim();
const config = graphConfigFromEnv();
if (!key || config.state !== "ok") {
  console.error(config.state === "error" ? config.error : "Set SERV_API_KEY, SERV_GRAPH_TRIAGE_ID and SERV_GRAPH_ADJUDICATION_ID first.");
  process.exit(2);
}
const outIndex = process.argv.indexOf("--out");
const out = outIndex > 0 ? process.argv[outIndex + 1] : null;
const run = servGraphRunner(key, PER_CALL_TIMEOUT_MS);
const samples = { lisbon: LISBON_REVIEW, clean: CLEAN_REVIEW, leak: LEAK_REVIEW };
const expected = { lisbon: "WAIT", clean: "SETTLE", leak: "REJECT" };
const evidence: unknown[] = [];
let failed = 0;
for (const [name, input] of Object.entries(samples)) {
  const policy = runPolicy(input);
  const { packet } = buildServPacket(input, policy.findings);
  const requestedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const result = await requestShardedOpinion(packet, config.ids, run, { injectionFlags: detectInputInjection(normalizeInput(input)) });
    const audit = buildAudit(input, result.opinion, {
      mode: "live", model: result.model, requestedAt, completedAt: new Date().toISOString(),
      responseId: result.responseId, usage: result.usage, shadowAgent: false, promptGuard: false,
      baseURL: SERV_BASE_URL, graphs: result.graphs, triageCorrections: result.triageCorrections, graphTrace: result.trace,
    });
    const trace = audit.serv.graphTrace!;
    const ok = audit.finalVerdict === expected[name as keyof typeof expected];
    if (!ok) failed += 1;
    console.log(`${ok ? "PASS" : "FAIL"} ${name}: graph2=${trace.graph2RawOpinion.verdict} gate=${trace.gate.verdictAfter} policy=${policy.verdict} final=${audit.finalVerdict} confidence=${audit.confidencePercent}% tokens(all attempts)=${trace.usageAllAttempts.totalTokens} elapsed=${trace.elapsedMs}ms`);
    for (const a of trace.attempts) console.log(`   ${a.role}#${a.attempt}: ${a.ok ? "ok" : a.error} ${a.durationMs}ms req=${a.requestId ?? "-"} tokens=${a.usage?.totalTokens ?? "-"}`);
    if (trace.corrections.length) console.log(`   reconciliation: ${trace.corrections.join("; ")}`);
    if (trace.rejectedSignals.length) console.log(`   refused: ${trace.rejectedSignals.map((r) => `${r.kind} (${r.reason})`).join("; ")}`);
    console.log(`   gate: ${trace.gate.reasons.join(" ") || "no floor"}${trace.gate.restoredDisputes.length ? ` restored ${trace.gate.restoredDisputes.length} dispute(s)` : ""}${trace.gate.rejectedOpinionDisputes.length ? ` removed ${trace.gate.rejectedOpinionDisputes.length} ungrounded` : ""}`);
    evidence.push({
      sample: name,
      expected: expected[name as keyof typeof expected],
      pass: ok,
      requestedAt,
      finalVerdict: audit.finalVerdict,
      confidencePercent: audit.confidencePercent,
      policyVerdict: policy.verdict,
      graph1: { riskTier: trace.rawTriage.riskTier, route: trace.rawTriage.route },
      reconciled: { riskTier: trace.reconciledTriage.riskTier, route: trace.reconciledTriage.route, disputes: trace.reconciledTriage.disputeSignals.length, fairness: trace.reconciledTriage.fairnessCandidates.length },
      corrections: trace.corrections,
      rejectedSignals: trace.rejectedSignals,
      graph2Verdict: trace.graph2RawOpinion.verdict,
      gate: { before: trace.gate.verdictBefore, after: trace.gate.verdictAfter, floor: trace.gate.floor, reasons: trace.gate.reasons, restoredDisputes: trace.gate.restoredDisputes.length, restoredFairness: trace.gate.restoredFairness.length, removedDisputes: trace.gate.rejectedOpinionDisputes.length },
      graph2InputSha256: trace.graph2InputSha256,
      payloadVersion: trace.payloadVersion,
      definitions: { triage: trace.definitions.triage.promptSha256, adjudication: trace.definitions.adjudication.promptSha256, graph2InputSchema: trace.definitions.adjudication.inputSchemaSha256 },
      attempts: trace.attempts,
      usageAllAttempts: trace.usageAllAttempts,
      elapsedMs: trace.elapsedMs,
      decisionLadder: trace.decisionLadder.map((s) => ({ stage: s.stage, verdict: s.verdict, outcome: s.outcome })),
    });
  } catch (error) {
    failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    console.log(`FAIL ${name}: ${message} after ${Date.now() - t0}ms`);
    if (error instanceof GraphPipelineError) {
      for (const a of error.attempts) console.log(`   ${a.role}#${a.attempt}: ${a.ok ? "ok" : a.error} ${a.durationMs}ms req=${a.requestId ?? "-"} tokens=${a.usage?.totalTokens ?? "-"}`);
      console.log(`   tokens spent (all attempts): ${error.usage.totalTokens}`);
    }
    evidence.push({ sample: name, pass: false, requestedAt, error: message, attempts: error instanceof GraphPipelineError ? error.attempts : [], usageAllAttempts: error instanceof GraphPipelineError ? error.usage : null, elapsedMs: Date.now() - t0 });
  }
}
if (out) {
  writeFileSync(out, `${JSON.stringify({ ranAt: new Date().toISOString(), graphs: config.ids, results: evidence }, null, 2)}\n`);
  console.log(`evidence written to ${out}`);
}
process.exit(failed ? 1 : 0);
