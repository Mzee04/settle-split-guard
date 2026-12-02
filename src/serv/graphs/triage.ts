import type { ServPacket } from "../../domain/types";

export type RiskTier = "HARD_FAIL" | "NEEDS_CONFIRMATION" | "CLEAN";
export type TriageRoute = "REJECT_PATH" | "REVIEW_PATH" | "FAST_PATH";

export type DisputeSignal = {
  quote: string;
  person: string;
  kind: "denial" | "amount" | "pay_later";
  unresolved: boolean;
};

export type Triage = {
  packetValid: boolean;
  validationErrors: string[];
  hardFailureIds: string[];
  warningIds: string[];
  fairnessCandidates: { person: string; amountCents: number; reason: string }[];
  riskTier: RiskTier;
  disputeSignals: DisputeSignal[];
  route: TriageRoute;
};

const TIER_RANK: Record<RiskTier, number> = { CLEAN: 0, NEEDS_CONFIRMATION: 1, HARD_FAIL: 2 };
const ROUTE_RANK: Record<TriageRoute, number> = { FAST_PATH: 0, REVIEW_PATH: 1, REJECT_PATH: 2 };

/**
 * Deterministic mirror of Graph 1's script and decision steps (1–4, 6).
 * It runs locally so the app can check the graph's triage and refuse a looser one.
 * Step 5 (dispute extraction) is an agent step; locally we only flag obvious phrases.
 */
export function localTriage(packet: ServPacket): Triage {
  const validationErrors: string[] = [];
  const aliases = new Set(packet.people.map((person) => person.alias));
  const balanceSum = packet.people.reduce((sum, person) => sum + person.balanceCents, 0);
  if (packet.people.some((person) => !Number.isInteger(person.balanceCents))) validationErrors.push("non-integer balance");
  if (balanceSum !== 0) validationErrors.push(`balances sum to ${balanceSum} cents, not 0`);
  for (const transfer of packet.transfers) {
    if (!Number.isInteger(transfer.amountCents) || transfer.amountCents <= 0) {
      validationErrors.push(`transfer ${transfer.from}→${transfer.to} is not a positive integer`);
    }
    if (!aliases.has(transfer.from) || !aliases.has(transfer.to)) {
      validationErrors.push(`transfer ${transfer.from}→${transfer.to} names an unknown person`);
    }
  }
  for (const expense of packet.expenses) {
    if (!Number.isInteger(expense.usdCents) || expense.shares.some((share) => !Number.isInteger(share.cents))) {
      validationErrors.push(`expense "${expense.memo}" has non-integer cents`);
    }
  }
  const hardFailureIds = packet.localFindings.filter((f) => f.hard && f.severity === "fail").map((f) => f.id);
  const warningIds = packet.localFindings.filter((f) => f.severity === "warn").map((f) => f.id);

  const totals = new Map<string, number>();
  for (const expense of packet.expenses) {
    for (const share of expense.shares) totals.set(share.person, (totals.get(share.person) ?? 0) + share.cents);
  }
  const values = [...totals.values()];
  const average = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const fairnessCandidates = [...totals.entries()]
    .filter(([, cents]) => average > 0 && cents > 2 * average)
    .map(([person, cents]) => ({ person, amountCents: cents, reason: "share is more than twice the group average" }));

  const packetValid = validationErrors.length === 0;
  const notes = packet.notes.trim();
  const riskTier: RiskTier =
    !packetValid || hardFailureIds.length > 0 ? "HARD_FAIL" : warningIds.length > 0 || notes.length > 0 ? "NEEDS_CONFIRMATION" : "CLEAN";
  const disputeSignals = obviousDisputes(notes);
  const route: TriageRoute =
    riskTier === "HARD_FAIL"
      ? "REJECT_PATH"
      : riskTier === "NEEDS_CONFIRMATION" || disputeSignals.some((d) => d.unresolved) || fairnessCandidates.length > 0
        ? "REVIEW_PATH"
        : "FAST_PATH";
  return { packetValid, validationErrors, hardFailureIds, warningIds, fairnessCandidates, riskTier, disputeSignals, route };
}

const DENIAL = /\b(i\s+didn'?t\s+(stay|eat|come|go|share|have|use)|take\s+me\s+off|not\s+mine|wasn'?t\s+there)\b/i;
const PAY_LATER = /\b(pay\s+(you\s+)?(later|next\s+week|tomorrow)|i'?ll\s+pay\s+later)\b/i;

function obviousDisputes(notes: string): DisputeSignal[] {
  if (!notes) return [];
  return notes
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const kind = DENIAL.test(line) ? "denial" : PAY_LATER.test(line) ? "pay_later" : null;
      if (!kind) return [];
      const speaker = /^([^:]{1,40}):/.exec(line)?.[1]?.trim() ?? "unknown";
      return [{ quote: line.slice(0, 200), person: speaker, kind, unresolved: true } as DisputeSignal];
    });
}

export function parseTriage(text: string): Triage {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    throw new Error("Triage graph did not return JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Triage graph returned a non-object.");
  const row = value as Record<string, unknown>;
  const riskTier = row.riskTier;
  const route = row.route;
  if (riskTier !== "HARD_FAIL" && riskTier !== "NEEDS_CONFIRMATION" && riskTier !== "CLEAN") {
    throw new Error("Triage graph riskTier was not HARD_FAIL, NEEDS_CONFIRMATION, or CLEAN.");
  }
  if (route !== "REJECT_PATH" && route !== "REVIEW_PATH" && route !== "FAST_PATH") {
    throw new Error("Triage graph route was not REJECT_PATH, REVIEW_PATH, or FAST_PATH.");
  }
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const objects = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : [];
  return {
    packetValid: row.packetValid !== false,
    validationErrors: strings(row.validationErrors),
    hardFailureIds: strings(row.hardFailureIds),
    warningIds: strings(row.warningIds),
    fairnessCandidates: objects(row.fairnessCandidates).map((f) => ({
      person: String(f.person ?? "unknown"),
      amountCents: Number.isInteger(f.amountCents) ? (f.amountCents as number) : 0,
      reason: String(f.reason ?? ""),
    })),
    riskTier,
    disputeSignals: objects(row.disputeSignals).map((d) => ({
      quote: String(d.quote ?? "").slice(0, 200),
      person: String(d.person ?? "unknown"),
      kind: d.kind === "amount" || d.kind === "pay_later" ? d.kind : "denial",
      unresolved: d.unresolved !== false,
    })),
    route,
  };
}

/**
 * The graph may add judgment (disputes) but may never be looser than code.
 * Hard failures, warnings, validity, tier and route are floored by the local triage.
 */
export function reconcileTriage(graph: Triage, local: Triage): { triage: Triage; corrections: string[] } {
  const corrections: string[] = [];
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  const hardFailureIds = union(graph.hardFailureIds, local.hardFailureIds);
  if (hardFailureIds.length !== graph.hardFailureIds.length) corrections.push("added hard failures the graph missed");
  const warningIds = union(graph.warningIds, local.warningIds);
  if (warningIds.length !== graph.warningIds.length) corrections.push("added warnings the graph missed");
  const packetValid = graph.packetValid && local.packetValid;
  if (packetValid !== graph.packetValid) corrections.push("packet invalid per local validation");
  let riskTier = graph.riskTier;
  if (TIER_RANK[local.riskTier] > TIER_RANK[riskTier]) {
    corrections.push(`risk tier raised ${riskTier} → ${local.riskTier}`);
    riskTier = local.riskTier;
  }
  const disputeSignals = graph.disputeSignals.length ? graph.disputeSignals : local.disputeSignals;
  if (!graph.disputeSignals.length && local.disputeSignals.length) corrections.push("kept locally detected dispute lines");
  const fairnessCandidates = graph.fairnessCandidates.length ? graph.fairnessCandidates : local.fairnessCandidates;
  let route = graph.route;
  const floorRoute: TriageRoute =
    riskTier === "HARD_FAIL"
      ? "REJECT_PATH"
      : riskTier === "NEEDS_CONFIRMATION" || disputeSignals.some((d) => d.unresolved) || fairnessCandidates.length > 0
        ? "REVIEW_PATH"
        : "FAST_PATH";
  if (ROUTE_RANK[floorRoute] > ROUTE_RANK[route]) {
    corrections.push(`route raised ${route} → ${floorRoute}`);
    route = floorRoute;
  }
  return {
    triage: {
      packetValid,
      validationErrors: union(graph.validationErrors, local.validationErrors),
      hardFailureIds,
      warningIds,
      fairnessCandidates,
      riskTier,
      disputeSignals,
      route,
    },
    corrections,
  };
}
