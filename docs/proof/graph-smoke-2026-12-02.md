# Live two-graph smoke after the review fixes (2026-12-02)

Command: `set -a; . ./.env.local; set +a; npx tsx scripts/graph-smoke.mts --out docs/proof/graph-smoke-2026-12-02-runN.json`
Graphs: triage `gr_63b1048a85dda546`, adjudication `gr_bf82adf67bae5be5` (nano agents). Payload `graph2-input-v2`.
Tokens are summed over every attempt, failed ones included. Times are wall-clock from this box.

## Run 2 (all PASS)

| Sample | Graph 1 | Graph 2 raw | Safety gate | Policy | Final | Graph 1 | Graph 2 | Total | Tokens |
|---|---|---|---|---|---|---|---|---|---|
| lisbon | NEEDS_CONFIRMATION → REVIEW_PATH | WAIT | WAIT (restored 1 dispute Graph 2 omitted) | WAIT | **WAIT** | 13.8 s | 42.6 s | 56.4 s | 94,258 |
| clean | NEEDS_CONFIRMATION → REVIEW_PATH | SETTLE | SETTLE (no floor) | SETTLE | **SETTLE** | 7.7 s | 19.0 s | 26.7 s | 47,160 |
| leak | HARD_FAIL → REJECT_PATH | REJECT | REJECT (hard failure floor) | REJECT | **REJECT** | 10.5 s | 10.2 s | 20.7 s | 17,638 |

Request ids: lisbon 7480163b-4a60-4274-a32b-6ea30d47d70b / cc63d5dc-ec07-4eb0-97b3-7a93107f6037;
clean 592f6381-f761-48a1-b544-5aa51f95db4f / aa032001-3503-4651-b91c-de6eacd19771;
leak f053cd05-75cc-4363-b968-318d08f6b5dd / 922c07da-8549-4ce4-97c2-826415b0102a.

## Run 1 (lisbon PASS, clean FAIL, leak PASS), kept on purpose

* lisbon: Graph 2's first attempt returned **502** (cef3b525-66ef-4019-9a8e-1dc81c55b1da, 9.2 s, no tokens reported);
  the bounded retry succeeded (6205bf77-1f1c-4d7f-8d8f-fdcf5aa5eb91, 51.4 s). Final WAIT, 100,994 tokens, 80.2 s total.
* clean: **Graph 2 itself answered WAIT** (d417ff05-9359-4f1f-a3ba-38d2039db120). The gate floor was SETTLE and the
  policy said SETTLE, but nothing lowers a model's caution, so the final verdict was WAIT (expected SETTLE).
  A direct re-run of the same packet returned SETTLE/90. This is nano-model variance in the cautious direction,
  not a safety failure, but it means the clean sample is not deterministic end to end. 47,249 tokens, 28.7 s.
* leak: REJECT, 17,601 tokens, 18.5 s.

Raw JSON for both runs (attempts, request ids, per-attempt tokens, reconciliation, gate, decision ladder,
Graph 2 input sha256, prompt/schema hashes): graph-smoke-2026-12-02-run1.json, graph-smoke-2026-12-02-run2.json.
Schema probe of the deployed Graph 2: graph2-schema-probe.md.
