# Settle Split Guard × SERV Graph Sharding (Expansion Round)

The review that used to be **one** SERV chat call now runs as **two composed SERV graphs**, with
deterministic code before, between, and after them.

```
ReviewInput ──► [code] policy: cents math · cashaddr · network · new/lookalike address
            ──► ServPacket (pseudonymised)
            ──► GRAPH 1  settle-split-guard · 1 · intake + risk triage      (gr_…)
                  S1 Script   validate packet (integer cents, balances sum to 0, known aliases)
                  S2 Script   collect hard-failure ids / warning ids from code findings
                  S3 Script   share concentration (> 2× group average → fairness candidate)
                  D4 Jev      risk tier: HARD_FAIL | NEEDS_CONFIRMATION | CLEAN
                  A5 Agent    dispute-signal extraction from untrusted chat     (gpt-5.4-nano)
                  D6 Jev      route: REJECT_PATH | REVIEW_PATH | FAST_PATH
            ──► [code] reconcileTriage: graph may add judgment, never loosen code (tier/route floored)
            ──► [code] serializeAdjudicationInput: map packet + triage onto Graph 2's input schema
            ──► GRAPH 2  settle-split-guard · 2 · adjudication + audit (nano) (gr_…)
                  D1 Jev      branch on triage.route
                  A2 Agent    fairness + dispute adjudication                   (gpt-5.4-nano)
                  A3 Agent    destination commentary                            (gpt-5.4-nano)
                  S4 Script   decision rules → SETTLE / WAIT / REJECT + confidence caps
                  A5 Agent    audit summary + reason trail quality check        (gpt-5.4-nano)
            ──► [code] second opinion: deterministic policy vs graph verdict → more cautious wins
            ──► AuditRecord (inputs hash, both graph ids + run/request ids, corrections, final verdict)
```

Why this split: arithmetic, address and network facts never touch a model (Script); routing is a
structured classification (Jev); only fairness, disputes, destination wording, and the audit summary
use an agent. The live Expansion Round Graph 2 uses GPT-5.4 Nano on every agent step so the
worst-case credit estimate stays runnable. A larger model can replace the fairness/dispute agent if
the organization has enough credits.

The two graphs do not share an input schema. Graph 2's inferred schema (`docs/graph2-input-schema.json`)
uses different field names (`shares.amountCents`, `localFindings.message`, `notes` as a string array,
`expenseId` on triage items) and `additionalProperties: false`. `serializeAdjudicationInput` is the
adapter; do not send Graph 1's packet shape to Graph 2.

## Create the graphs (console.openserv.ai → Graphs → New graph)

1. Graph 1: paste `graphs/1-intake-triage.prompt.md`, agent model `gpt-5.4-nano`, name
   `settle-split-guard · 1 · intake + risk triage`, **Generate**.
   After generation, allow `amountCents: null` in the `validate_packet` script
   (`f.amountCents !== null && !Number.isInteger(...)`), and keep optional packet fields
   required-nullable so omitted keys do not 502.
2. Graph 2: paste `graphs/2-adjudication-audit.prompt.md`, agent model `gpt-5.4-nano`, name
   `settle-split-guard · 2 · adjudication + audit (nano)`, **Generate**. Starting from a
   larger model can make Simulate fail with a 402 credit estimate even when a real run would
   be cheap. Confirm the Input schema (or adapt `serializeAdjudicationInput` plus
   `docs/graph2-input-schema.json`) before sending live traffic.
3. Check the generated split (Script / Decision / Agent) matches the diagram; use **Simulate** to
   exercise every branch.
4. Copy each graph id (settings button beside the name) into `.env.local`:
   `SERV_GRAPH_TRIAGE_ID=gr_…` and `SERV_GRAPH_ADJUDICATION_ID=gr_…`.
5. `set -a; . ./.env.local; set +a; npx tsx scripts/graph-smoke.mts` — expects
   Lisbon → WAIT, clean flat → SETTLE, one-cent leak → REJECT, and prints both graph run ids.

The Expansion Round graphs used for the live smoke test are
`gr_63b1048a85dda546` (Graph 1) and `gr_bf82adf67bae5be5` (Graph 2). They are not secrets; set
them in the environment, not in committed config.

Graphs are called like a model: `POST /v1/responses` with `model: "gr_…"` and the JSON input in
`instructions` (no streaming). Without the two ids the app falls back to the original single call.

## Tests

- `npm test` — Graph Sharding unit tests in `src/serv/graphs/` (prompt node coverage, id parsing,
  local triage mirror, refusal of a looser graph triage, Graph 1 null-safe packet JSON, Graph 2
  schema adapter vs `docs/graph2-input-schema.json`, retry on non-JSON, end-to-end second opinion).
- `npx tsx scripts/prompt-dryrun.mts` — runs both graph prompts unsharded through SERV to prove the
  prompts and schemas line up before generating graphs.
- `npx tsx scripts/graph-smoke.mts` — live end-to-end run of both graphs on the three samples.
