import type { ServPacket } from "../../domain/types";
import type { DisputeSignal, Triage } from "./triage";

/**
 * Graph 2 input, schema version 2 (docs/graph2-input-schema.v2.json).
 * v1 (docs/graph2-input-schema.json, inferred by the console) dropped memos, payer, amounts,
 * currency, split mode, dispute kind/unresolved and fairness amounts. v2 keeps all of them.
 * Nothing about an expense association is invented: when a signal cannot be tied to exactly
 * one expense, expenseId is null and the candidates are listed.
 */
export const ADJUDICATION_PAYLOAD_VERSION = "graph2-input-v2";

export type AdjudicationExpense = {
  id: string;
  memo: string;
  payer: string;
  usdCents: number;
  currency: string;
  splitMode: string;
  shares: { person: string; amountCents: number }[];
};

/**
 * - `memo-match`: the quote shares distinctive words with exactly one expense memo.
 * - `sole-share`: the person has a share on exactly one expense.
 * - `ambiguous`: more than one expense fits; see candidateExpenseIds.
 * - `none`: no expense fits.
 * - `group-total`: the signal is about the person's total across expenses, not one item.
 */
export type ExpenseAssociation = "memo-match" | "sole-share" | "ambiguous" | "none" | "group-total";

export type AdjudicationPacket = {
  network: ServPacket["network"];
  people: { alias: string; balanceCents: number; payoutAddress: string | null; savedAddress: string | null }[];
  expenses: AdjudicationExpense[];
  transfers: ServPacket["transfers"];
  localFindings: { id: string; hard: boolean; severity: string; message: string }[];
  notes: string[];
};

/**
 * Explicit "no single expense" marker. The deployed Graph 2 run fails (502) on `expenseId: null`
 * and on `""` (see docs/proof/graph2-schema-probe.md), so the wire carries this marker plus the
 * candidate list instead of a guessed id. It is never a real expense id (those are `exp-N`).
 */
export const UNASSOCIATED = "unassociated";

export type AdjudicationFairness = {
  person: string;
  amountCents: number;
  reason: string;
  expenseId: string;
  candidateExpenseIds: string[];
};

export type AdjudicationDispute = {
  quote: string;
  person: string;
  kind: DisputeSignal["kind"];
  unresolved: boolean;
  expenseId: string;
  candidateExpenseIds: string[];
};

/** Local-only detail kept in the audit next to the wire payload. */
export type AssociationRecord = {
  signal: "dispute" | "fairness";
  ref: string;
  source: "graph" | "local" | "both";
  expenseId: string | null;
  association: ExpenseAssociation;
  candidateExpenseIds: string[];
};

export type AdjudicationTriage = {
  packetValid: boolean;
  validationErrors: string[];
  hardFailureIds: string[];
  warningIds: string[];
  fairnessCandidates: AdjudicationFairness[];
  riskTier: Triage["riskTier"];
  disputeSignals: AdjudicationDispute[];
  route: Triage["route"];
};

export type AdjudicationInput = {
  packet: AdjudicationPacket;
  triage: AdjudicationTriage;
};

export function expenseIdAt(index: number): string {
  return `exp-${index}`;
}

export function serializeAdjudicationInput(packet: ServPacket, triage: Triage): AdjudicationInput {
  return buildAdjudicationInput(packet, triage).input;
}

export function buildAdjudicationInput(packet: ServPacket, triage: Triage): { input: AdjudicationInput; associations: AssociationRecord[] } {
  const expenses: AdjudicationExpense[] = packet.expenses.map((expense, index) => ({
    id: expenseIdAt(index),
    memo: expense.memo,
    payer: expense.payer,
    usdCents: expense.usdCents,
    currency: expense.currency,
    splitMode: expense.splitMode,
    shares: expense.shares.map((share) => ({ person: share.person, amountCents: share.cents })),
  }));

  const associations: AssociationRecord[] = [];
  const fairness = triage.fairnessCandidates.map((candidate) => {
    const found = associateFairness(candidate.person, expenses);
    associations.push({ signal: "fairness", ref: candidate.person, source: candidate.source ?? "graph", ...found });
    return {
      person: candidate.person,
      amountCents: candidate.amountCents,
      reason: candidate.reason,
      expenseId: found.expenseId ?? UNASSOCIATED,
      candidateExpenseIds: found.candidateExpenseIds,
    };
  });
  const disputes = triage.disputeSignals.map((signal) => {
    const found = associateDispute(signal, expenses);
    associations.push({ signal: "dispute", ref: signal.quote, source: signal.source ?? "graph", ...found });
    return {
      quote: signal.quote,
      person: signal.person,
      kind: signal.kind,
      unresolved: signal.unresolved,
      expenseId: found.expenseId ?? UNASSOCIATED,
      candidateExpenseIds: found.candidateExpenseIds,
    };
  });

  const input: AdjudicationInput = {
    packet: {
      network: packet.network,
      people: packet.people.map((person) => ({
        alias: person.alias,
        balanceCents: person.balanceCents,
        payoutAddress: person.payoutAddress ?? null,
        savedAddress: person.savedAddress ?? null,
      })),
      expenses,
      transfers: packet.transfers.map((transfer) => ({ from: transfer.from, to: transfer.to, amountCents: transfer.amountCents })),
      localFindings: packet.localFindings.map((finding) => ({
        id: finding.id,
        hard: finding.hard,
        severity: finding.severity,
        message: findingMessage(finding.title, finding.detail),
      })),
      notes: notesToArray(packet.notes),
    },
    triage: {
      packetValid: triage.packetValid,
      validationErrors: [...triage.validationErrors],
      hardFailureIds: [...triage.hardFailureIds],
      warningIds: [...triage.warningIds],
      fairnessCandidates: fairness,
      riskTier: triage.riskTier,
      disputeSignals: disputes,
      route: triage.route,
    },
  };
  return { input, associations };
}

export function notesToArray(notes: string): string[] {
  return notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function findingMessage(title: string, detail: string): string {
  const head = title.trim();
  const body = detail.trim();
  if (!head) return body;
  if (!body || body === head) return head;
  if (body.startsWith(head)) return body;
  return `${head}: ${body}`;
}

type Association = { expenseId: string | null; association: ExpenseAssociation; candidateExpenseIds: string[] };

/** Fairness is about a person's total, so it is tied to one expense only when they share exactly one. */
export function associateFairness(person: string, expenses: AdjudicationExpense[]): Association {
  const mine = expensesSharedBy(person, expenses);
  if (mine.length === 1) return { expenseId: mine[0]!, association: "sole-share", candidateExpenseIds: mine };
  return { expenseId: null, association: mine.length === 0 ? "none" : "group-total", candidateExpenseIds: mine };
}

export function associateDispute(signal: Pick<DisputeSignal, "quote" | "person">, expenses: AdjudicationExpense[]): Association {
  const quoteTokens = new Set(words(signal.quote));
  const scored = expenses
    .map((expense) => ({ id: expense.id, score: words(expense.memo).filter((word) => quoteTokens.has(word)).length }))
    .filter((row) => row.score > 0);
  if (scored.length > 0) {
    const best = Math.max(...scored.map((row) => row.score));
    const top = scored.filter((row) => row.score === best).map((row) => row.id);
    if (top.length === 1) return { expenseId: top[0]!, association: "memo-match", candidateExpenseIds: top };
    return { expenseId: null, association: "ambiguous", candidateExpenseIds: top };
  }
  const mine = expensesSharedBy(signal.person, expenses);
  if (mine.length === 1) return { expenseId: mine[0]!, association: "sole-share", candidateExpenseIds: mine };
  return { expenseId: null, association: mine.length === 0 ? "none" : "ambiguous", candidateExpenseIds: mine };
}

function expensesSharedBy(person: string, expenses: AdjudicationExpense[]): string[] {
  return expenses.filter((expense) => expense.shares.some((share) => share.person === person && share.amountCents > 0)).map((expense) => expense.id);
}

const STOP = new Set(["that", "this", "with", "from", "have", "paid", "will", "until", "after", "line", "share", "please", "about", "they", "them", "there", "were", "what", "when", "your", "mine"]);

function words(text: string): string[] {
  return (text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((word) => !STOP.has(word));
}
