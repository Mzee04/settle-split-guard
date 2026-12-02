import type { ServPacket } from "../../domain/types";
import type { DisputeSignal, Triage } from "./triage";

export type AdjudicationExpense = {
  id: string;
  shares: { person: string; amountCents: number }[];
};

export type AdjudicationPacket = {
  network: ServPacket["network"];
  people: ServPacket["people"];
  expenses: AdjudicationExpense[];
  transfers: ServPacket["transfers"];
  localFindings: { id: string; hard: boolean; severity: string; message: string }[];
  notes: string[];
};

export type AdjudicationTriage = {
  packetValid: boolean;
  validationErrors: string[];
  hardFailureIds: string[];
  warningIds: string[];
  fairnessCandidates: { person: string; expenseId: string; reason: string }[];
  riskTier: Triage["riskTier"];
  disputeSignals: { quote: string; person: string; expenseId: string }[];
  route: Triage["route"];
};

/** Exact `{ packet, triage }` body Graph 2's input schema accepts (`additionalProperties: false`). */
export type AdjudicationInput = {
  packet: AdjudicationPacket;
  triage: AdjudicationTriage;
};

export function expenseIdAt(index: number): string {
  return `exp-${index}`;
}

/**
 * Map Graph 1's packet + reconciled triage onto Graph 2's inferred input schema.
 * Does not change `serializeGraphPacket` (Graph 1 already passes that schema).
 */
export function serializeAdjudicationInput(packet: ServPacket, triage: Triage): AdjudicationInput {
  const expenses: AdjudicationExpense[] = packet.expenses.map((expense, index) => ({
    id: expenseIdAt(index),
    shares: expense.shares.map((share) => ({ person: share.person, amountCents: share.cents })),
  }));
  const memos = packet.expenses.map((expense, index) => ({ id: expenseIdAt(index), memo: expense.memo }));

  return {
    packet: {
      network: packet.network,
      people: packet.people.map((person) => ({
        alias: person.alias,
        balanceCents: person.balanceCents,
        payoutAddress: person.payoutAddress ?? null,
        savedAddress: person.savedAddress ?? null,
      })),
      expenses,
      transfers: packet.transfers.map((transfer) => ({
        from: transfer.from,
        to: transfer.to,
        amountCents: transfer.amountCents,
      })),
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
      fairnessCandidates: triage.fairnessCandidates.map((candidate) => ({
        person: candidate.person,
        expenseId: expenseIdForPerson(candidate.person, expenses),
        reason: candidate.reason,
      })),
      riskTier: triage.riskTier,
      disputeSignals: triage.disputeSignals.map((signal) => ({
        quote: signal.quote,
        person: signal.person,
        expenseId: expenseIdForDispute(signal, memos, expenses),
      })),
      route: triage.route,
    },
  };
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

function expenseIdForPerson(person: string, expenses: AdjudicationExpense[]): string {
  let best: { id: string; amountCents: number } | null = null;
  for (const expense of expenses) {
    const share = expense.shares.find((item) => item.person === person);
    if (!share) continue;
    if (!best || share.amountCents > best.amountCents) best = { id: expense.id, amountCents: share.amountCents };
  }
  return best?.id ?? expenses[0]?.id ?? "";
}

function expenseIdForDispute(
  signal: DisputeSignal,
  memos: { id: string; memo: string }[],
  expenses: AdjudicationExpense[],
): string {
  const quoteTokens = new Set(words(signal.quote));
  let best: { id: string; score: number } | null = null;
  for (const expense of memos) {
    const score = words(expense.memo).filter((word) => quoteTokens.has(word)).length;
    if (score > 0 && (!best || score > best.score)) best = { id: expense.id, score };
  }
  if (best) return best.id;
  const byPerson = expenses.find((expense) => expense.shares.some((share) => share.person === signal.person));
  if (byPerson) return byPerson.id;
  return expenses[0]?.id ?? "";
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [];
}
