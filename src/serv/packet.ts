import { expenseShares, rawBalances } from "../domain/ledger";
import { normalizeInput } from "../domain/normalize";
import { openTransfers } from "../domain/ledger";
import type { Finding, Pseudonym, ReviewInput, ServPacket } from "../domain/types";

export function legendFor(input: ReviewInput): Pseudonym[] {
  return [...input.group.members]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((member, index) => ({
      memberId: member.id,
      name: member.name,
      alias: input.pseudonymize ? `Member ${index + 1}` : member.name,
    }));
}

const WORD = "[\\p{L}\\p{M}\\p{N}_]";

/**
 * Best-effort pseudonymization. Replaces each full name and each name token (Unicode-aware,
 * whole-word) with the person's alias. Tokens of two letters or fewer only match with the
 * exact capitalization, so "Al" is masked but the word "al" in "al fresco" is not.
 * It cannot catch nicknames, misspellings, or names written inside other words.
 */
export function maskNames(text: string, legend: Pseudonym[], enabled: boolean): string {
  if (!enabled || !text) return text;
  const pairs = legend
    .flatMap((item) => {
      const full = item.name.normalize("NFC").trim();
      const tokens = full.split(/[\s\-–—]+/u).filter((token) => token.length >= 2);
      return [full, ...tokens].filter((name) => name.length > 0).map((name) => ({ name, alias: item.alias }));
    })
    .sort((a, b) => b.name.length - a.name.length);
  let next = text.normalize("NFC");
  const seen = new Set<string>();
  for (const pair of pairs) {
    const short = [...pair.name].length <= 2;
    const key = short ? pair.name : pair.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const pattern = new RegExp(`(?<!${WORD})${escapeRegExp(pair.name)}(?!${WORD})`, short ? "gu" : "giu");
    next = next.replace(pattern, pair.alias);
  }
  return next;
}

const CASHADDR = /\b(?:(?:bitcoincash|bchtest|bchreg):)?[qp][02-9ac-hj-np-z]{40,60}\b/gi;
const LEGACY_ADDR = /\b[13][1-9A-HJ-NP-Za-km-z]{25,34}\b/g;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE = /(?<![\w])\+?\d[\d\s().-]{7,}\d(?![\w])/g;

/**
 * Best-effort removal of contact details and payout addresses pasted into free text.
 * Addresses go unless the review opts in. Emails and phone numbers go whenever names are pseudonymized.
 */
export function redactSensitive(text: string, options: { addresses: boolean; contacts: boolean }): string {
  if (!text) return text;
  let next = text;
  if (options.addresses) next = next.replace(CASHADDR, "[address]").replace(LEGACY_ADDR, "[address]");
  if (options.contacts) next = next.replace(EMAIL, "[email]").replace(PHONE, (match) => (match.replace(/\D/g, "").length >= 9 ? "[phone]" : match));
  return next;
}

export function buildServPacket(input: ReviewInput, findings: Finding[]): { packet: ServPacket; legend: Pseudonym[] } {
  const normalized = normalizeInput(input);
  const legend = legendFor(normalized);
  const aliasOf = (memberId: string) => legend.find((item) => item.memberId === memberId)?.alias ?? memberId;
  const mask = (text: string) =>
    redactSensitive(maskNames(text, legend, normalized.pseudonymize), {
      addresses: !normalized.includeAddresses,
      contacts: normalized.pseudonymize,
    });
  let balances: { memberId: string; cents: number }[] = [];
  try {
    balances = rawBalances(normalized.group).map((balance) => ({ memberId: balance.memberId, cents: balance.cents }));
  } catch {
    balances = normalized.group.members.map((member) => ({ memberId: member.id, cents: 0 }));
  }
  const balanceOf = new Map(balances.map((balance) => [balance.memberId, balance.cents]));
  let transfers = normalized.proposedTransfers ?? [];
  if (!normalized.proposedTransfers) {
    try {
      transfers = openTransfers(normalized.group).transfers;
    } catch {
      transfers = [];
    }
  }
  const packet: ServPacket = {
    network: normalized.network,
    groupName: mask(normalized.group.name),
    people: normalized.group.members.map((member) => {
      const payout = normalized.receivers.find((receiver) => receiver.memberId === member.id)?.address;
      return {
        alias: aliasOf(member.id),
        balanceCents: balanceOf.get(member.id) ?? 0,
        // OpenServ graph input schemas mark these required-nullable; omit them and the run 502s.
        payoutAddress: normalized.includeAddresses && payout ? payout : null,
        savedAddress: normalized.includeAddresses && member.address ? member.address : null,
      };
    }),
    expenses: normalized.group.expenses.map((expense) => {
      let shares: { memberId: string; cents: number }[] = [];
      try {
        shares = expenseShares(expense);
      } catch {
        shares = [];
      }
      return {
        memo: mask(expense.memo),
        payer: aliasOf(expense.payerId),
        usdCents: expense.usdCents,
        currency: expense.currency,
        splitMode: expense.splitMode,
        shares: shares.map((share) => ({ person: aliasOf(share.memberId), cents: share.cents })),
      };
    }),
    transfers: transfers.map((transfer) => ({
      from: aliasOf(transfer.fromId),
      to: aliasOf(transfer.toId),
      amountCents: transfer.amountCents,
    })),
    localFindings: findings.map((finding) => ({
      id: finding.id,
      severity: finding.severity,
      hard: finding.hard,
      title: mask(finding.title),
      detail: mask(finding.detail),
      person: finding.person ? mask(finding.person) : null,
      amountCents: finding.amountCents !== undefined ? finding.amountCents : null,
    })),
    notes: mask(normalized.notes),
    addressesIncluded: normalized.includeAddresses,
    namesPseudonymized: normalized.pseudonymize,
  };
  return { packet, legend };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}


/** Graph-bound JSON: every required-nullable field is present as a value or `null` (never omitted). */
export function serializeGraphPacket(packet: ServPacket): ServPacket {
  return {
    ...packet,
    people: packet.people.map((person) => ({
      alias: person.alias,
      balanceCents: person.balanceCents,
      payoutAddress: person.payoutAddress ?? null,
      savedAddress: person.savedAddress ?? null,
    })),
    localFindings: packet.localFindings.map((finding) => ({
      id: finding.id,
      severity: finding.severity,
      hard: finding.hard,
      title: finding.title,
      detail: finding.detail,
      person: finding.person ?? null,
      amountCents: finding.amountCents ?? null,
    })),
  };
}
