# Settle Split Guard

Settle Split Guard reviews a group settlement **before anyone signs**. It is an Open Track entry for [SERV Hackathon Edition 02](https://www.openserv.ai/hackathon-2).

Public code: [github.com/Mzee04/settle-split-guard](https://github.com/Mzee04/settle-split-guard).

Expected live demo, once the Render blueprint is applied: [settle-split-guard.onrender.com](https://settle-split-guard.onrender.com). That service is on Render’s free tier, so the first load after a sleep can take about 30 seconds while the instance wakes. Until that deploy exists, run it locally with the steps below. Demo mode does not need a key.

[Settlemany](https://github.com/Mzee04/settlemany) already nets a group’s shared expenses and closes them in **one Bitcoin Cash transaction**, with each payer signing only their own input. That ledger is a live BCH BLAZE entry, and this project does not modify it. The guard sits in front of it. SERV Reasoning recommends **SETTLE**, **WAIT**, or **REJECT**. A deterministic policy checks the same proposal and can overrule the model. People keep the authority to sign.

“The model decided” is not a settlement. The audit record stores the inputs hash, every check, both evaluators, and the final verdict, so a review can be replayed.


## Graph Sharding (SERV Hackathon 02 Expansion Round)

Reviews can run through two composed SERV graphs — **intake + risk triage** feeding **adjudication + audit** — with
script steps for the math and rules, Jev decision steps for routing, and agent steps for disputes, fairness,
and the audit trail. The pipeline is:

**Deterministic policy → Graph 1 → local reconciliation → Graph 2 → final server-side safety gate → combined verdict**

* Both graph outputs are validated strictly (AJV, no coercion, no extra keys); one bounded retry per graph.
* Reconciliation grounds every graph quote in the notes, checks people and finding ids, and **merges** graph and
  locally detected disputes and fairness candidates (it never drops a local one).
* Graph 2 receives memos, payer, amounts, currency, split mode, dispute kind/unresolved and fairness amounts
  (`graph2-input-v2`). An expense association is only sent when exactly one expense fits; otherwise the explicit
  marker `"unassociated"` plus the candidate ids.
* The **safety gate** floors Graph 2's verdict on the evidence: a verified hard failure → REJECT; an unresolved
  grounded dispute, a computed fairness concern, a warning or a prompt-injection tripwire → WAIT. Disputes and
  fairness items Graph 2 left out are restored; ungrounded ones it invented are removed and logged.
* A whole-run deadline (165 s) aborts provider calls; tokens are counted over every attempt, failed ones included.
* The audit records the raw and reconciled triage, corrections, refused signals, the Graph 2 input hash, the raw
  Graph 2 opinion, the gate decision, prompt/schema hashes and the decision ladder; the UI shows the ladder.

See [GRAPH_SHARDING.md](GRAPH_SHARDING.md) and [docs/proof](docs/proof). Set both `SERV_GRAPH_TRIAGE_ID` and
`SERV_GRAPH_ADJUDICATION_ID` to enable it. With neither set the original single call is used; with only one set,
a malformed id, or the same id twice, live reviews fail with an explicit configuration error.

> **Advisory, not a firewall.** The guard is a pre-settlement advisory check. Settlemany does not read its verdict,
> so it cannot stop anyone from signing there. A disabled “Proceed” button means “do not sign yet”, nothing more.

## What it checks

1. **Math integrity (deterministic).** Expense shares are integer cents, using the same split and netting rules as Settlemany. Balances must sum to zero, every proposed payment must match what that person owes, and applying the payments must clear the group. A one-cent leak is a hard failure.
2. **Fairness (SERV).** Someone ticked onto an item they said they did not share, an unusual split, or one person carrying a disproportionate share. Each flag names the person, the amount, and the reason.
3. **Destination risk (deterministic, with SERV commentary).** A payout address that is new to the group, a lookalike of a known address (shared prefix or suffix, or a small edit distance), the wrong network (mainnet vs chipnet), or an invalid cashaddr. Invalid addresses and the wrong network are hard failures.
4. **Dispute signals (SERV).** Optional pasted chat or receipt notes. Unresolved lines such as “I didn’t stay” or “I’ll pay later” hold the verdict at WAIT or REJECT.
5. **A final verdict** with a confidence score and a short plain-English summary.

### Second opinion

The deterministic policy runs beside SERV. The final verdict is the **more cautious** of the two.

- If SERV says SETTLE and a hard rule fails (math, invalid cashaddr, wrong network), the final verdict is **REJECT**. The screen shows the disagreement.
- If SERV says SETTLE and the policy only has a warning (a new or lookalike address), the final verdict is **WAIT**, and the disagreement is shown.
- SERV can still WAIT or REJECT on fairness or the chat when the policy is clean. The model cannot loosen a harder policy verdict.
- A SERV **REJECT** with no deterministic hard failure behind it is unsupported (a structural check, not a text match). It drops to WAIT when the opinion carries a structured fairness, dispute or destination concern, otherwise to the policy verdict. Text that asserts a wrong network, an invalid address or broken math without a matching hard failure is annotated **unsupported by policy** in the audit, but a text match never lowers a verdict on its own.
- Notes, memos, names and the group story are scanned by a deterministic prompt-injection tripwire. A hit is a policy warning (WAIT) and is listed in the audit.
- Settlement history (`settled`) is validated on import: unique ids, positive whole cents, known payer and payee, and a 64-hex txid when one is given. A leg without a txid is an **unverified historical claim** (WAIT); a leg with a txid is **txid-referenced**, not verified, because the guard does not look transactions up on-chain.
- A payout address with no saved address to compare against is a **first-time address** and needs confirmation (WAIT).
- Pseudonymization is best-effort: full names and name tokens (Unicode-aware, whole word; two-letter tokens only with exact capitalization), plus cashaddr/legacy addresses, emails and phone numbers in notes, memos, the group name and finding text. Nicknames and misspellings can slip through.
- Changing the draft after a review marks the review **outdated**: approval and the handoff are disabled until it is reviewed again. Only the newest review request can update the screen.
- `/api/review` limits body size (256 KB) and per-field lengths, rate-limits live reviews per client (3/min, 20/hour), caps concurrent live reviews (2), and stops live reviews for the day when `SERV_DAILY_LIVE_REVIEWS` (150) or `SERV_DAILY_TOKEN_BUDGET` (4,000,000 tokens) is reached. Counters are in memory, per instance.
- Empty or non-JSON SERV bodies are retried twice. A timeout, a rejected key (401), rate limiting (429), or a 5xx response is shown as a short message, and the page offers **Review again in demo mode**. The provider’s raw body is not shown.
- Each expense line is capped at $10,000,000 so the cents stay exact. An empty group, a single person, or a group with no expenses is **REJECT**.

A person can record an override only on **WAIT**. That name and reason are written into the audit, and only then does “Proceed to Settlemany” unlock. **REJECT** stays closed. **SETTLE** unlocks without an override. The handoff opens [Settlemany](https://mzee04.github.io/settlemany/). Settlemany keeps its ledger in that browser, so the guard also downloads the group JSON. This app never signs and never broadcasts.

## How SERV Reasoning is used

The server calls the OpenAI-compatible API at `https://inference-api.openserv.ai/v1` with `gpt-5.4-mini`. The key is `SERV_API_KEY`, read in the route handler and passed into the client. It is not a `NEXT_PUBLIC_` variable and it is not in client code.

Every request sends a system prompt. The verdict is forced through a JSON schema. Two SERV tools ride along: `serv_prompt_guard`, because the pasted chat is untrusted, and `serv_shadow_agent`, which checks that a SETTLE draft does not ignore a hard failure, a fairness flag without a person and a reason, or a short reason trail.

```ts
const client = new OpenAI({
  baseURL: "https://inference-api.openserv.ai/v1",
  apiKey, // process.env.SERV_API_KEY, read only in the route handler
});

const completion = await client.chat.completions.create({
  model: "gpt-5.4-mini",
  reasoning_effort: "low",
  messages: [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: JSON.stringify(packet) },
  ],
  response_format: {
    type: "json_schema",
    json_schema: { name: "settlement_verdict", strict: true, schema: VERDICT_SCHEMA },
  },
  tools: [
    { type: "function", function: { name: "serv_prompt_guard" } },
    { type: "function", function: { name: "serv_shadow_agent", parameters: shadowParameters } },
  ],
});
```

`tool_choice` is omitted. SERV removes `serv_*` tools before the upstream model sees the request and forwards `tool_choice` as-is, so a leftover `tool_choice` is rejected with “tool_choice is only allowed when tools are specified.” The JSON schema on `response_format` is what forces the verdict.

The full call is in `src/serv/client.ts`. The system prompt is in `src/serv/prompt.ts`. The route is `src/app/api/review/route.ts`.

Without a key, or with demo mode on, the app does not call SERV. The three bundled samples replay recorded responses and are labelled **Demo data**. Any other input gets a local stand-in that says it is not a model. Live failures return an error and offer the recorded demo. They do not pretend a failed call succeeded.

## Architecture

```text
Browser (Next.js)
  ledger, notes, payout addresses, privacy toggles
        |
        |  POST /api/review   (no API key in the body)
        v
Route handler
  1. Deterministic policy   src/domain/mathCheck.ts, destination.ts, policy.ts
  2. Pseudonymized packet   src/serv/packet.ts
  3. SERV or recorded demo  src/serv/client.ts, src/serv/demo.ts
  4. Combiner               src/domain/verdict.ts
        |
        v
Audit JSON  (inputs hash, checks, both evaluators, verdict, reason trail)
```

Money is integer cents. Splits and minimum-transfer netting are ported from Settlemany so the guard argues about the same numbers the ledger will settle. Cashaddr validation follows the [CashAddr spec](https://github.com/bitcoincashorg/bitcoincash.org/blob/master/spec/cashaddr.md), including the checksum, so a lookalike that breaks the checksum is an invalid address rather than a warning.

Groups import as Settlemany JSON: one group object, or the `settlemany.v1` localStorage blob (`{ network, groups }`). A Settlemany share link does not contain the ledger. The page says so and tells you where that browser stores it.

## Privacy

Sent to SERV, and only when you press Review:

- expense memos, amounts, who paid, and how the split was set
- names, or `Member 1`… aliases if pseudonymize is on (it is on by default)
- the pasted notes
- payout addresses only if you check “Include receiver addresses”

Not sent:

- private keys, seeds, xpubs, signatures
- the API key
- addresses, when that box is unchecked (the destination check still runs on the server, and SERV sees the finding in words)

The on-screen payload preview is the object the server would forward. The audit download contains that packet. With pseudonyms on, the name legend is in the audit so you can read it on this device. Do not publish that file if the legend should stay private.

## Run it locally

```bash
npm install
npm test
npm run dev
```

The dev server listens on [http://127.0.0.1:3847](http://127.0.0.1:3847). Demo mode works with no key. Load **Lisbon weekend**, **a clean flat**, or **the one-cent leak**, then press **Review before settling**.

For a live verdict:

```bash
cp .env.example .env.local
# set SERV_API_KEY in .env.local — get a key at https://console.openserv.ai
npm run dev
```

Turn **Demo mode** off. The health check at `/api/health` reports whether a key is configured. It does not return the key.

```bash
npm run lint
npm run build
npm start
```

`npm start` runs `scripts/start.cjs`. It binds `0.0.0.0` and uses `PORT` when that variable is a number, otherwise 3847. Node 22 or newer is required (`engines` and `NODE_VERSION` in `render.yaml`).

## Demo mode

| Sample | What you should see |
| --- | --- |
| Lisbon weekend | **WAIT**. Daniel is still on a $60 hotel share he denied. Kenji said he will pay later. Maya’s payout shares a long prefix with her saved address. Both evaluators wait. Proceed stays off until a person records an override. |
| Clean flat | **SETTLE**. Rent and power, saved addresses, a short agreement in the notes. Proceed unlocks. |
| One-cent leak | SERV’s recorded answer says **SETTLE** and misses the cent. The policy says **REJECT**. The final verdict is **REJECT**, the disagreement is on screen, and Proceed stays off. |

Edit a note or an address and review again. If the inputs hash changes, the trail shows which checks flipped. Replaying the original inputs keeps the verdict. Edited inputs in demo mode are labelled as a stand-in, not as the recorded model.

## Deploy

This repo includes `render.yaml` for a free Render web service. `SERV_API_KEY` is declared with `sync: false`, so the Blueprint never writes a key into the file. Set the key in the Render dashboard. The expected public URL is [https://settle-split-guard.onrender.com](https://settle-split-guard.onrender.com). On the free tier the process sleeps when idle, and the first request after that can take about 30 seconds.

1. Connect [github.com/Mzee04/settle-split-guard](https://github.com/Mzee04/settle-split-guard) in the Render dashboard.
2. In the Render dashboard, create a Blueprint from `render.yaml` (or a web service with build `npm ci && npm test && npm run build` and start `npm start`).
3. Set `SERV_API_KEY` in the environment. Leave it unset to run demo-only.
4. Render sets `PORT`. `npm start` reads it in Node and binds `0.0.0.0`. `NODE_VERSION` is 22. `/api/health` is the health check.
5. Free web services spin down after a period of inactivity. The filesystem is ephemeral. Audits stay in the browser that requested them. Nothing here needs a database.

The same Next.js app runs on a Vercel-style host: import the project, set `SERV_API_KEY` in the project environment, and leave the API route as a serverless function. Do not mark the key as exposed to the browser.

## Tests

`npm test` covers cent splits and remainder assignment, zero-sum balances, the one-cent leak, an amounts split that does not add up, the $10,000,000 cap, empty and one-person ledgers, cashaddr checksums, lookalike and wrong-network addresses, the verdict combiner including the SETTLE-overruled-by-REJECT case and unsupported network claims, human override, recorded demo reviews, replay diffs, Settlemany JSON import, invalid JSON, SERV JSON parsing, friendly messages for timeout, 401, 429, and 5xx, and a scan that keeps the API key out of client code.

## Revenue model

The review is the product, not a cut of the group’s debts. Settlemany settlement stays free.

- **Per group.** The organizer pays a flat review fee when they ask for a live SERV verdict. A reasonable public price is $1, or a few thousand sats, per review. Recorded demo reviews stay free so a group can see the gate before they pay.
- **Organizer add-on.** A trip host, a roommate ledger, or a wallet that embeds the guard pays a monthly seat. The settle button in that product stays locked until a guard verdict exists, and WAIT still requires a named human override.

This build does not charge anyone. There is no checkout.

## Layout

- `src/domain` — cents, splits, netting, cashaddr, math, destination, policy, combiner, samples
- `src/serv` — packet, prompt, schema, recorded responses, live client
- `src/app/api` — `POST /api/review`, `GET /api/health`
- `src/components` — the review screen
- `SUBMISSION.md` — hackathon write-up, demo script, and a draft X post (not posted)
