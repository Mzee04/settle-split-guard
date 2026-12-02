// Pre-console sanity check: runs each graph's system prompt as ONE plain SERV chat call
// (no sharding) through the same two-stage pipeline, to prove the prompts and schemas line up.
// Run: set -a; . ./.env.local; set +a; npx tsx scripts/prompt-dryrun.mts
import OpenAI from "openai";
import { runPolicy } from "../src/domain/policy";
import { CLEAN_REVIEW, LEAK_REVIEW, LISBON_REVIEW } from "../src/domain/sample";
import type { GraphRunner } from "../src/serv/graphs/client";
import { requestShardedOpinion } from "../src/serv/graphs/pipeline";
import { ADJUDICATION_GRAPH_PROMPT, TRIAGE_GRAPH_PROMPT } from "../src/serv/graphs/prompts";
import { buildServPacket } from "../src/serv/packet";
import { buildAudit } from "../src/serv/review";
import { SERV_BASE_URL } from "../src/serv/prompt";
import { VERDICT_SCHEMA } from "../src/serv/schema";
import { TRIAGE_SCHEMA } from "../src/serv/graphs/schema";

const client = new OpenAI({ baseURL: SERV_BASE_URL, apiKey: process.env.SERV_API_KEY! });
const ids = { triage: "prompt:triage", adjudication: "prompt:adjudication" };
const run: GraphRunner = async (id, input) => {
  const r = await client.chat.completions.create({
    model: "gpt-5.4-mini",
    reasoning_effort: "low",
    messages: [
      { role: "system", content: id === ids.triage ? TRIAGE_GRAPH_PROMPT : ADJUDICATION_GRAPH_PROMPT },
      { role: "user", content: JSON.stringify(input) },
    ],
    response_format: { type: "json_schema", json_schema: { name: id === ids.triage ? "triage" : "settlement_verdict", strict: true, schema: (id === ids.triage ? TRIAGE_SCHEMA : VERDICT_SCHEMA) as unknown as Record<string, unknown> } },
  });
  return { text: r.choices[0]?.message?.content ?? "", responseId: r.id, requestId: null, usage: null };
};
const expected = { lisbon: "WAIT", clean: "SETTLE", leak: "REJECT" } as const;
for (const [name, input] of Object.entries({ lisbon: LISBON_REVIEW, clean: CLEAN_REVIEW, leak: LEAK_REVIEW })) {
  const policy = runPolicy(input);
  const { packet } = buildServPacket(input, policy.findings);
  try {
    const res = await requestShardedOpinion(packet, ids, run);
    const audit = buildAudit(input, res.opinion, { mode: "live", model: "dryrun", requestedAt: "", completedAt: "", responseId: null, usage: null, shadowAgent: false, promptGuard: false, baseURL: SERV_BASE_URL });
    const ok = audit.finalVerdict === expected[name as keyof typeof expected] && res.opinion.verdict === expected[name as keyof typeof expected];
    console.log(`${ok ? "PASS" : "CHECK"} ${name}: triage=${res.graphs[0]!.summary} | model verdict=${res.opinion.verdict} policy=${policy.verdict} final=${audit.finalVerdict}`);
    console.log(`   disputes=${res.opinion.disputes.length} fairness=${res.opinion.fairness.length} trail=${res.opinion.reasonTrail.length} :: ${res.opinion.summary}`);
  } catch (e) {
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : e}`);
  }
}
