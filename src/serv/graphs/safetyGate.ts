import type { InjectionFlag } from "../../domain/injection";
import type { ServDispute, ServFairness, ServOpinion, Verdict } from "../../domain/types";
import { normalizeQuote, quoteGrounded, type Triage } from "./triage";

const RANK: Record<Verdict, number> = { SETTLE: 0, WAIT: 1, REJECT: 2 };

export type GateRecord = {
  verdictBefore: Verdict;
  verdictAfter: Verdict;
  floor: Verdict;
  /** Why the floor is what it is. Each line names its evidence. */
  reasons: string[];
  restoredDisputes: ServDispute[];
  restoredFairness: ServFairness[];
  /** Graph 2 dispute items whose quote is not in the notes or whose person is not an alias. Kept out of the result. */
  rejectedOpinionDisputes: { quote: string; person: string; reason: string }[];
  /** Graph 2 fairness items naming someone who is not in the packet. */
  rejectedOpinionFairness: { person: string; reason: string }[];
  /** Places where Graph 2 tried to mark a deterministically flagged dispute resolved. */
  keptUnresolved: string[];
};

export type GateContext = {
  /** The reconciled (grounded, merged) triage that went into Graph 2. */
  triage: Triage;
  /** Notes exactly as the graphs saw them. */
  notes: string;
  aliases: string[];
  /** Local finding ids that are verified hard failures. */
  localHardFailureIds: string[];
  /** True when deterministic code (not the graph) says the packet is invalid. */
  localPacketInvalid: boolean;
  injectionFlags: InjectionFlag[];
};

/**
 * Final server-side safety gate, after Graph 2 returns and before the policy combine.
 * Graph 2 can add caution. It cannot erase evidence by leaving it out:
 *  - a verified hard failure or locally invalid packet floors the verdict at REJECT;
 *  - an unresolved grounded dispute, a computed fairness concern, a warning, or an injection
 *    tripwire floors it at WAIT;
 *  - omitted unresolved disputes and computed fairness candidates are restored into the opinion;
 *  - model-only claims that are not grounded in the notes or packet are removed and logged.
 */
export function applySafetyGate(opinion: ServOpinion, context: GateContext): { opinion: ServOpinion; gate: GateRecord } {
  const aliases = new Set(context.aliases);
  const reasons: string[] = [];
  const rejectedOpinionDisputes: GateRecord["rejectedOpinionDisputes"] = [];
  const rejectedOpinionFairness: GateRecord["rejectedOpinionFairness"] = [];
  const keptUnresolved: string[] = [];

  // 1. Verify Graph 2's own dispute quotes and people.
  const disputes: ServDispute[] = [];
  for (const item of opinion.disputes) {
    if (!quoteGrounded(item.quote, context.notes)) {
      rejectedOpinionDisputes.push({ quote: item.quote, person: item.person, reason: "quote does not appear in the notes" });
      continue;
    }
    if (item.person !== "unknown" && !aliases.has(item.person)) {
      disputes.push({ ...item, person: "unknown", reason: `${item.reason} (person “${item.person}” is not in the packet)` });
      continue;
    }
    disputes.push(item);
  }

  // 2. Restore unresolved triage disputes Graph 2 omitted or tried to close.
  const restoredDisputes: ServDispute[] = [];
  for (const signal of context.triage.disputeSignals.filter((item) => item.unresolved)) {
    const match = disputes.find((item) => similar(item.quote, signal.quote));
    const deterministic = signal.source === "local" || signal.source === "both";
    if (match) {
      if (!match.unresolved && deterministic) {
        match.unresolved = true;
        match.reason = `${match.reason} Kept unresolved by the server-side safety gate: a deterministic detector flagged this line and only a person can close it.`;
        keptUnresolved.push(signal.quote);
      }
      continue;
    }
    const restored: ServDispute = {
      quote: signal.quote,
      person: signal.person,
      unresolved: true,
      reason: `Restored by the server-side safety gate: triage (${signal.source ?? "graph"}) found this unresolved ${signal.kind.replace("_", " ")} line and Graph 2 left it out.`,
    };
    disputes.push(restored);
    restoredDisputes.push(restored);
  }

  // 3. Fairness: drop unknown people, restore computed candidates Graph 2 omitted.
  const fairness: ServFairness[] = [];
  for (const item of opinion.fairness) {
    if (!aliases.has(item.person)) {
      rejectedOpinionFairness.push({ person: item.person, reason: "person is not an alias in the packet" });
      continue;
    }
    fairness.push(item);
  }
  const restoredFairness: ServFairness[] = [];
  for (const candidate of context.triage.fairnessCandidates) {
    const confirmed = candidate.source === "local" || candidate.source === "both";
    if (!confirmed || fairness.some((item) => item.person === candidate.person)) continue;
    const restored: ServFairness = {
      person: candidate.person,
      amountCents: candidate.amountCents,
      reason: `Restored by the server-side safety gate: ${candidate.reason} (computed by code) and Graph 2 left it out.`,
    };
    fairness.push(restored);
    restoredFairness.push(restored);
  }

  // 4. Verdict floor from evidence only.
  let floor: Verdict = "SETTLE";
  if (context.localHardFailureIds.length > 0) {
    floor = "REJECT";
    reasons.push(`Hard failure in deterministic findings: ${context.localHardFailureIds.join(", ")}.`);
  }
  if (context.localPacketInvalid) {
    floor = "REJECT";
    reasons.push("Deterministic validation says the packet is invalid.");
  }
  const raise = (to: Verdict, why: string) => {
    if (RANK[to] > RANK[floor]) floor = to;
    reasons.push(why);
  };
  if (!context.triage.packetValid && !context.localPacketInvalid) raise("WAIT", "Graph 1 called the packet invalid without local support; held for a person.");
  const unresolved = disputes.filter((item) => item.unresolved);
  if (unresolved.length > 0) raise("WAIT", `${unresolved.length} unresolved dispute${unresolved.length === 1 ? "" : "s"} grounded in the notes.`);
  const computed = context.triage.fairnessCandidates.filter((c) => c.source === "local" || c.source === "both");
  if (computed.length > 0) raise("WAIT", `Computed fairness concern for ${computed.map((c) => c.person).join(", ")}.`);
  if (context.triage.warningIds.length > 0) raise("WAIT", `Warnings: ${context.triage.warningIds.join(", ")}.`);
  if (context.injectionFlags.length > 0) {
    raise("WAIT", `Prompt-injection tripwire in ${[...new Set(context.injectionFlags.map((flag) => flag.field))].join(", ")}.`);
  }

  const verdictBefore = opinion.verdict;
  const verdictAfter: Verdict = RANK[floor] > RANK[verdictBefore] ? floor : verdictBefore;
  const changed = verdictAfter !== verdictBefore;
  let confidencePercent = opinion.confidencePercent;
  if (changed) confidencePercent = Math.min(confidencePercent, verdictAfter === "REJECT" ? 40 : 55);
  const evidenceChanged = restoredDisputes.length + restoredFairness.length + rejectedOpinionDisputes.length + rejectedOpinionFairness.length + keptUnresolved.length > 0;
  const gateStep = {
    step: "Server-side safety gate",
    because: changed
      ? `Graph 2 said ${verdictBefore}; the evidence floor is ${floor} (${reasons.join(" ")}). Raised to ${verdictAfter}.`
      : evidenceChanged
        ? `Verdict ${verdictAfter} stands. The gate corrected the evidence list: ${restoredDisputes.length} dispute(s) and ${restoredFairness.length} fairness item(s) restored, ${rejectedOpinionDisputes.length + rejectedOpinionFairness.length} ungrounded item(s) removed.`
        : `Verdict ${verdictAfter} is at or above the evidence floor (${floor}).`,
  };
  return {
    opinion: {
      ...opinion,
      verdict: verdictAfter,
      confidencePercent,
      summary: changed ? `${opinion.summary} The server-side safety gate raised the verdict to ${verdictAfter}: ${reasons[0] ?? "evidence floor"}` : opinion.summary,
      disputes,
      fairness,
      reasonTrail: [...opinion.reasonTrail, gateStep],
    },
    gate: { verdictBefore, verdictAfter, floor, reasons, restoredDisputes, restoredFairness, rejectedOpinionDisputes, rejectedOpinionFairness, keptUnresolved },
  };
}

function similar(a: string, b: string): boolean {
  const x = normalizeQuote(a);
  const y = normalizeQuote(b);
  return x === y || (x.length >= 8 && y.includes(x)) || (y.length >= 8 && x.includes(y));
}
