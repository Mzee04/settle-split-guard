import type { ServPacket } from "../../domain/types";
import { parseGraphJson } from "./validate";

export type RiskTier = "HARD_FAIL" | "NEEDS_CONFIRMATION" | "CLEAN";
export type TriageRoute = "REJECT_PATH" | "REVIEW_PATH" | "FAST_PATH";

export type SignalSource = "graph" | "local" | "both";

export type DisputeSignal = {
  quote: string;
  person: string;
  kind: "denial" | "amount" | "pay_later";
  unresolved: boolean;
  /** Set by reconciliation. Absent on raw Graph 1 output. */
  source?: SignalSource;
};

export type FairnessCandidate = {
  person: string;
  amountCents: number;
  reason: string;
  /** `local` and `both` are confirmed by deterministic code; `graph` is model-only. */
  source?: SignalSource;
};

/** A graph signal that reconciliation refused, with the reason. Recorded in the audit. */
export type RejectedSignal = {
  kind: "dispute" | "fairness" | "hardFailureId" | "warningId";
  value: string;
  reason: string;
};

export type Triage = {
  packetValid: boolean;
  validationErrors: string[];
  hardFailureIds: string[];
  warningIds: string[];
  fairnessCandidates: FairnessCandidate[];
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

/** Strict: the graph output must match TRIAGE_SCHEMA exactly (see validate.ts). */
export function parseTriage(text: string): Triage {
  const row = parseGraphJson(text, "triage") as Triage;
  return {
    packetValid: row.packetValid,
    validationErrors: row.validationErrors.map((item) => clip(item, 240)),
    hardFailureIds: [...row.hardFailureIds],
    warningIds: [...row.warningIds],
    fairnessCandidates: row.fairnessCandidates.map((f) => ({ person: clip(f.person, 80), amountCents: f.amountCents, reason: clip(f.reason, 240) })),
    riskTier: row.riskTier,
    disputeSignals: row.disputeSignals.map((d) => ({ quote: clip(d.quote, 200), person: clip(d.person, 80), kind: d.kind, unresolved: d.unresolved })),
    route: row.route,
  };
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** Lowercase, unify quotes/dashes, collapse whitespace, drop a trailing ellipsis. */
export function normalizeQuote(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`´]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/(\.\.\.|…)\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A quote is grounded when its normalized text appears verbatim in the normalized notes. */
export function quoteGrounded(quote: string, notes: string): boolean {
  const needle = normalizeQuote(quote);
  if (needle.length < 4) return false;
  return normalizeQuote(notes).includes(needle);
}

function sameQuote(a: string, b: string): boolean {
  const x = normalizeQuote(a);
  const y = normalizeQuote(b);
  return x === y || (x.length >= 8 && y.includes(x)) || (y.length >= 8 && x.includes(y));
}

export type ReconcileContext = {
  /** Notes exactly as the graph saw them (masked). */
  notes: string;
  aliases: string[];
  /** localFindings the packet carried; graph hard/warning ids must reference these. */
  findings: { id: string; hard: boolean; severity: string }[];
};

/**
 * The graph may add judgment (disputes) but may never be looser than code.
 * Hard failures, warnings, validity, tier and route are floored by the local triage.
 */
export function reconcileTriage(
  graph: Triage,
  local: Triage,
  context?: ReconcileContext,
): { triage: Triage; corrections: string[]; rejected: RejectedSignal[] } {
  const corrections: string[] = [];
  const rejected: RejectedSignal[] = [];
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

  // 1. Graph finding ids must point at real local findings of the right kind.
  let graphHard = graph.hardFailureIds;
  let graphWarn = graph.warningIds;
  if (context) {
    const hardIds = new Set(context.findings.filter((f) => f.hard && f.severity === "fail").map((f) => f.id));
    const warnIds = new Set(context.findings.filter((f) => f.severity === "warn").map((f) => f.id));
    graphHard = graph.hardFailureIds.filter((id) => {
      if (hardIds.has(id)) return true;
      rejected.push({ kind: "hardFailureId", value: id, reason: "not a hard failing local finding" });
      return false;
    });
    graphWarn = graph.warningIds.filter((id) => {
      if (warnIds.has(id)) return true;
      rejected.push({ kind: "warningId", value: id, reason: "not a warning local finding" });
      return false;
    });
  }
  const hardFailureIds = union(graphHard, local.hardFailureIds);
  if (hardFailureIds.length !== graphHard.length) corrections.push("added hard failures the graph missed");
  const warningIds = union(graphWarn, local.warningIds);
  if (warningIds.length !== graphWarn.length) corrections.push("added warnings the graph missed");

  const packetValid = graph.packetValid && local.packetValid;
  if (packetValid !== graph.packetValid) corrections.push("packet invalid per local validation");
  let riskTier = graph.riskTier;
  if (TIER_RANK[local.riskTier] > TIER_RANK[riskTier]) {
    corrections.push(`risk tier raised ${riskTier} → ${local.riskTier}`);
    riskTier = local.riskTier;
  }

  // 2. Disputes: ground graph quotes in the notes, then merge with local lines (never drop a local one).
  const aliases = context ? new Set(context.aliases) : null;
  const disputeSignals: DisputeSignal[] = [];
  for (const signal of graph.disputeSignals) {
    if (context && !quoteGrounded(signal.quote, context.notes)) {
      rejected.push({ kind: "dispute", value: signal.quote, reason: "quote does not appear in the notes" });
      continue;
    }
    let person = signal.person;
    if (aliases && person !== "unknown" && !aliases.has(person)) {
      rejected.push({ kind: "dispute", value: `${signal.quote} (person “${person}”)`, reason: "person is not an alias in the packet; kept the quote as person unknown" });
      person = "unknown";
    }
    const existing = disputeSignals.find((item) => sameQuote(item.quote, signal.quote));
    if (existing) {
      existing.unresolved = existing.unresolved || signal.unresolved;
      continue;
    }
    disputeSignals.push({ ...signal, person, source: "graph" });
  }
  let addedLocal = 0;
  for (const signal of local.disputeSignals) {
    const match = disputeSignals.find((item) => sameQuote(item.quote, signal.quote));
    if (match) {
      match.source = "both";
      if (signal.unresolved && !match.unresolved) {
        // A deterministic detector flagged the line; the graph calling it resolved is not enough to drop it.
        match.unresolved = true;
        corrections.push(`kept “${signal.quote.slice(0, 60)}” unresolved (local detector)`);
      }
      if (match.person === "unknown" && signal.person !== "unknown" && (!aliases || aliases.has(signal.person))) match.person = signal.person;
      continue;
    }
    disputeSignals.push({ ...signal, source: "local" });
    addedLocal += 1;
  }
  if (addedLocal > 0) corrections.push(`kept ${addedLocal} locally detected dispute line${addedLocal === 1 ? "" : "s"} the graph missed`);

  // 3. Fairness: merge by person. Local candidates are computed, so they are confirmed.
  const fairnessCandidates: FairnessCandidate[] = [];
  for (const candidate of graph.fairnessCandidates) {
    if (aliases && !aliases.has(candidate.person)) {
      rejected.push({ kind: "fairness", value: candidate.person, reason: "person is not an alias in the packet" });
      continue;
    }
    if (!Number.isSafeInteger(candidate.amountCents) || candidate.amountCents < 0) {
      rejected.push({ kind: "fairness", value: candidate.person, reason: "amountCents is not a non-negative integer" });
      continue;
    }
    const existing = fairnessCandidates.find((item) => item.person === candidate.person);
    if (existing) existing.amountCents = Math.max(existing.amountCents, candidate.amountCents);
    else fairnessCandidates.push({ ...candidate, source: "graph" });
  }
  let addedFair = 0;
  for (const candidate of local.fairnessCandidates) {
    const match = fairnessCandidates.find((item) => item.person === candidate.person);
    if (match) {
      match.source = "both";
      // The computed total wins over the model's number.
      match.amountCents = candidate.amountCents;
      continue;
    }
    fairnessCandidates.push({ ...candidate, source: "local" });
    addedFair += 1;
  }
  if (addedFair > 0) corrections.push(`kept ${addedFair} computed fairness candidate${addedFair === 1 ? "" : "s"} the graph missed`);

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
    rejected,
  };
}
