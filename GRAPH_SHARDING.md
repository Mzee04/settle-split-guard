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
                  A5 Agent    dispute-signal extraction from untrusted chat     (small: gpt-5.4-nano)
                  D6 Jev      route: REJECT_PATH | REVIEW_PATH | FAST_PATH
            ──► [code] reconcileTriage: graph may add judgment, never loosen code (tier/route floored)
            ──► GRAPH 2  settle-split-guard · 2 · adjudication + audit       (gr_…)
                  D1 Jev      branch on triage.route
                  A2 Agent    fairness + dispute adjudication (deep ambiguity) (large: gpt-5.4)
                  A3 Agent    destination commentary                          (small: gpt-5.4-nano)
                  S4 Script   decision rules → SETTLE / WAIT / REJECT + confidence caps
                  A5 Agent    audit summary + reason trail quality check      (small: gpt-5.4-nano)
            ──► [code] second opinion: deterministic policy vs graph verdict → more cautious wins
            ──► AuditRecord (inputs hash, both graph ids + run/request ids, corrections, final verdict)
```

Why this split: arithmetic, address and network facts never touch a model (Script); routing is a
structured classification (Jev); only the genuinely ambiguous step — "did Member 3 really share the
hotel, given this chat?" — gets the larger model, and formatting/QC get a nano model.

## Create the graphs (console.openserv.ai → Graphs → New graph)

1. Graph 1: paste `graphs/1-intake-triage.prompt.md`, agent model `gpt-5.4-nano`, name
   `settle-split-guard · 1 · intake + risk triage`, **Generate**.
2. Graph 2: paste `graphs/2-adjudication-audit.prompt.md`, agent model `gpt-5.4`, name
   `settle-split-guard · 2 · adjudication + audit`, **Generate**. Then set the destination-commentary
   and audit/QC agent steps to `gpt-5.4-nano`.
3. Check the generated split (Script / Decision / Agent) matches the diagram; use **Simulate** to
   exercise every branch.
4. Copy each graph id (settings button beside the name) into `.env.local`:
   `SERV_GRAPH_TRIAGE_ID=gr_…` and `SERV_GRAPH_ADJUDICATION_ID=gr_…`.
5. `set -a; . ./.env.local; set +a; npx tsx scripts/graph-smoke.mts` — expects
   Lisbon → WAIT, clean flat → SETTLE, one-cent leak → REJECT, and prints both graph run ids.

Graphs are called like a model: `POST /v1/responses` with `model: "gr_…"` and the JSON input in
`instructions` (no streaming). Without the two ids the app falls back to the original single call.

## Tests

- `npm test` — 11 new tests in `src/serv/graphs/pipeline.test.ts` (prompt node coverage, id parsing,
  local triage mirror, refusal of a looser graph triage, retry on non-JSON, end-to-end second opinion).
- `npx tsx scripts/prompt-dryrun.mts` — runs both graph prompts unsharded through SERV to prove the
  prompts and schemas line up before generating graphs.
