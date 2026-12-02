# Graph 2 input schema probe (live, deployed graph `gr_bf82adf67bae5be5`)

Run on 2026-12-02 (UTC) with the Lisbon sample, calling Graph 2 directly through
`POST https://inference-api.openserv.ai/v1/responses` (`model` = graph id, input JSON in
`instructions`). The console's inferred input schema (docs/graph2-input-schema.json, v1) says
`additionalProperties: false` everywhere, so the question was which richer fields the deployed
graph actually tolerates. Base = the v1 body. Each row adds one change.

| Variant | Change vs. v1 body | HTTP | Time | `x-openserv-request-id` | Tokens |
|---|---|---|---|---|---|
| memo only | `packet.expenses[].memo` | 200 | 35.7 s | 3f5bbf4f-190a-4261-9af8-f9c8bcec6638 | n/a |
| A | full v2 packet: expenses carry `memo, payer, usdCents, currency, splitMode` | 200 | 21.0 s | 9590a2fc-a584-4d09-99ee-aa61e165a632 | 20,717 |
| B | disputes carry `kind, unresolved` | 200 | 33.5 s | fc0de088-4367-4160-b928-3d3b61fdd6a0 | 65,092 |
| C | dispute `expenseId: null` | 502 | 4.5 s / 7.0 s | 5fcc6dc0-7d5d-46ea-9483-f47634aedbb6, ff04d957-6093-4340-8867-adf85dc4e7bd | 0 |
| H | dispute `expenseId: ""` | 502 | 4.0 s / 7.8 s | 920503e2-333f-41bf-a19a-2305e193e69b, 93b2085d-b33c-47d9-aad7-4e6b4e34b9f8 | 0 |
| I | dispute `expenseId: "unassociated"` | 200 | 35.9 s | 472d7126-a758-4562-b7b3-c68ec6e1de4d | 65,218 |
| F | B + `candidateExpenseIds` | 200 | 39.7 s | 58019119-bd46-4c85-a7bf-a8598ccd116a | 66,166 |
| G | fairness candidate carries `amountCents` | 200 | 43.3 s | 89937286-ea5e-4760-9073-ed98290acce8 | 65,126 |
| E1 | B + `source` | 200 | 36.1 s | b7213a5c-61f9-4d31-aa99-b7b358357a80 | 64,813 |
| E2 | B + `association` | 200 | 23.8 s | 3ded53b2-33a7-4a70-96e4-77abc351b0e4 | 20,845 |
| E | B + `source` + `association` | 502 ×3 | ~3 s | 24f0b107-7dcd-49ee-b029-cdcd3eca55dd, b91fc3d2-1367-4564-a4b4-3aa5c03f9e36, 1781327f-49a9-4f45-90e6-6c570e8709ac | 0 |
| D | B + `source` + `association` + `candidateExpenseIds` | 502, 200, 502 | 2.8 s / 40.4 s / 3.7 s | 5657be7c-…, 3982e344-d81c-48b4-8ecc-bc195cb57e49, ed323de4-76ce-4536-8474-7c55b7fdb33d | 65,880 on the 200 |

One further sequential retry hung for more than 5 minutes until the socket closed (no response).
That is why the pipeline now has a total deadline and per-call abort.

## What the app sends (graph2-input-v2, docs/graph2-input-schema.v2.json)

* `packet.expenses[]`: `id, memo, payer, usdCents, currency, splitMode, shares[{person, amountCents}]`
* `triage.disputeSignals[]`: `quote, person, kind, unresolved, expenseId, candidateExpenseIds`
* `triage.fairnessCandidates[]`: `person, amountCents, reason, expenseId, candidateExpenseIds`
* `expenseId` is `exp-N` only when exactly one expense fits; otherwise the explicit marker
  `"unassociated"` plus the candidate list. Nothing is guessed.
* `source` (graph/local/both) and `association` (memo-match/sole-share/ambiguous/none/group-total)
  are kept in the audit (`serv.graphTrace.associations`), not sent, because the deployed graph
  fails when both are present.

## Console change still recommended (needs a browser session)

The deployed graph tolerates the v2 fields above but its declared schema is still v1. To make the
console enforce v2 and to allow `expenseId: null` instead of the marker, replace Graph 2's input
schema with docs/graph2-input-schema.v2.json, then change `expenseId` in both
`triage.disputeSignals.items` and `triage.fairnessCandidates.items` to `{"type": ["string", "null"]}`.
Optional extras if wanted: `source` (enum graph/local/both) and `association`
(enum memo-match/sole-share/ambiguous/none/group-total) on both item types.
