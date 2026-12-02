// Live end-to-end check of the two composed SERV graphs on the three built-in samples.
// Needs SERV_API_KEY, SERV_GRAPH_TRIAGE_ID and SERV_GRAPH_ADJUDICATION_ID in the env.
// Run: set -a; . ./.env.local; set +a; npx tsx scripts/graph-smoke.mts
import { runPolicy } from "../src/domain/policy";
import { CLEAN_REVIEW, LEAK_REVIEW, LISBON_REVIEW } from "../src/domain/sample";
import { servGraphRunner } from "../src/serv/graphs/client";
import { graphIdsFromEnv } from "../src/serv/graphs/config";
import { requestShardedOpinion } from "../src/serv/graphs/pipeline";
import { buildServPacket } from "../src/serv/packet";
import { buildAudit } from "../src/serv/review";
import { SERV_BASE_URL } from "../src/serv/prompt";

const key = process.env.SERV_API_KEY?.trim();
const ids = graphIdsFromEnv();
if (!key || !ids) {
  console.error("Set SERV_API_KEY, SERV_GRAPH_TRIAGE_ID and SERV_GRAPH_ADJUDICATION_ID first.");
  process.exit(2);
}
const run = servGraphRunner(key, 120_000);
const samples = { lisbon: LISBON_REVIEW, clean: CLEAN_REVIEW, leak: LEAK_REVIEW };
const expected = { lisbon: "WAIT", clean: "SETTLE", leak: "REJECT" };
let failed = 0;
for (const [name, input] of Object.entries(samples)) {
  const policy = runPolicy(input);
  const { packet } = buildServPacket(input, policy.findings);
  const requestedAt = new Date().toISOString();
  try {
    const result = await requestShardedOpinion(packet, ids, run);
    const audit = buildAudit(input, result.opinion, {
      mode: "live", model: result.model, requestedAt, completedAt: new Date().toISOString(),
      responseId: result.responseId, usage: result.usage, shadowAgent: false, promptGuard: false,
      baseURL: SERV_BASE_URL, graphs: result.graphs, triageCorrections: result.triageCorrections,
    });
    const ok = audit.finalVerdict === expected[name as keyof typeof expected];
    if (!ok) failed += 1;
    const tokens = result.usage?.totalTokens != null ? ` tokens=${result.usage.totalTokens}` : "";
    console.log(`${ok ? "PASS" : "FAIL"} ${name}: graph=${result.opinion.verdict} policy=${policy.verdict} final=${audit.finalVerdict} confidence=${result.opinion.confidencePercent}%${tokens}`);
    console.log(`   summary: ${result.opinion.summary}`);
    for (const g of result.graphs) console.log(`   ${g.role}: ${g.graphId} ${g.summary} ${g.durationMs}ms req=${g.requestId ?? "-"}`);
    if (result.triageCorrections.length) console.log(`   triage corrections: ${result.triageCorrections.join("; ")}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
process.exit(failed ? 1 : 0);
