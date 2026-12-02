import { importSettlemany } from "../domain/importGroup";
import type { Group } from "../domain/ledger";
import type { Transfer } from "../domain/netting";
import type { ReviewInput } from "../domain/types";

/** Per-field limits. They bound what one request can send to a paid model. */
export const LIMITS = {
  notes: 8000,
  members: 40,
  expenses: 80,
  partsPerExpense: 40,
  receivers: 40,
  settled: 200,
  transfers: 200,
  id: 64,
  name: 80,
  groupName: 120,
  story: 1000,
  memo: 200,
  fxNote: 200,
} as const;

function groupFieldLimitError(group: Group): string | null {
  if (group.id.length > LIMITS.id) return "The group id is too long.";
  if (group.name.length > LIMITS.groupName) return `The group name is limited to ${LIMITS.groupName} characters.`;
  if ((group.story ?? "").length > LIMITS.story) return `The group story is limited to ${LIMITS.story} characters.`;
  for (const member of group.members) {
    if (member.id.length > LIMITS.id) return "A member id is too long.";
    if (member.name.length > LIMITS.name) return `Member names are limited to ${LIMITS.name} characters.`;
    if (member.address.length > 120) return "A saved address is unexpectedly long.";
  }
  for (const expense of group.expenses) {
    if (expense.id.length > LIMITS.id) return "An expense id is too long.";
    if (expense.memo.length > LIMITS.memo) return `Expense memos are limited to ${LIMITS.memo} characters.`;
    if ((expense.fxNote ?? "").length > LIMITS.fxNote) return `FX notes are limited to ${LIMITS.fxNote} characters.`;
    if (expense.parts.length > LIMITS.partsPerExpense) return `An expense can be split ${LIMITS.partsPerExpense} ways at most.`;
  }
  const settled = group.settled ?? [];
  if (settled.length > LIMITS.settled) return `The settlement history is limited to ${LIMITS.settled} entries.`;
  for (const leg of settled) {
    if (leg.id.length > LIMITS.id) return "A settlement id is too long.";
    if ((leg.memo ?? "").length > LIMITS.memo) return `Settlement memos are limited to ${LIMITS.memo} characters.`;
  }
  return null;
}

export function parseReviewRequest(body: unknown): { ok: true; input: ReviewInput; forceDemo: boolean } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Send a JSON object." };
  const row = body as Record<string, unknown>;
  const network = row.network === "mainnet" ? "mainnet" : row.network === "chipnet" ? "chipnet" : null;
  if (!network) return { ok: false, error: "Network must be chipnet or mainnet." };
  if (typeof row.notes !== "string") return { ok: false, error: "Notes must be a string. Send an empty string if there are none." };
  if (row.notes.length > 8000) return { ok: false, error: "Notes are limited to 8000 characters." };
  const imported = importSettlemany(row.group);
  if (!imported.ok) return imported;
  const group = imported.value.groups[0];
  if (!group) return { ok: false, error: "The group was empty." };
  if (group.members.length > 40) return { ok: false, error: "This guard reviews groups of up to 40 people." };
  if (group.expenses.length > 80) return { ok: false, error: "This guard reviews up to 80 expenses at a time." };
  const fieldError = groupFieldLimitError(group);
  if (fieldError) return { ok: false, error: fieldError };
  if (!Array.isArray(row.receivers)) return { ok: false, error: "Receivers must be a list." };
  if (row.receivers.length > LIMITS.receivers) return { ok: false, error: `Send at most ${LIMITS.receivers} payout addresses.` };
  const receivers: { memberId: string; address: string }[] = [];
  for (const receiver of row.receivers) {
    if (!receiver || typeof receiver !== "object") return { ok: false, error: "A receiver entry is not an object." };
    const item = receiver as Record<string, unknown>;
    if (typeof item.memberId !== "string" || typeof item.address !== "string") {
      return { ok: false, error: "Each receiver needs a memberId and an address string." };
    }
    if (item.address.length > 120) return { ok: false, error: "An address is unexpectedly long." };
    if (item.memberId.length > LIMITS.id) return { ok: false, error: "A receiver memberId is too long." };
    receivers.push({ memberId: item.memberId, address: item.address });
  }
  let proposedTransfers: Transfer[] | undefined;
  if (row.proposedTransfers !== undefined) {
    if (!Array.isArray(row.proposedTransfers)) return { ok: false, error: "proposedTransfers must be a list." };
    if (row.proposedTransfers.length > 200) return { ok: false, error: "Too many proposed payments." };
    proposedTransfers = [];
    for (const transfer of row.proposedTransfers) {
      if (!transfer || typeof transfer !== "object") return { ok: false, error: "A payment entry is not an object." };
      const item = transfer as Record<string, unknown>;
      if (typeof item.fromId !== "string" || typeof item.toId !== "string" || typeof item.amountCents !== "number") {
        return { ok: false, error: "Each payment needs fromId, toId, and amountCents." };
      }
      proposedTransfers.push({ fromId: item.fromId, toId: item.toId, amountCents: item.amountCents });
    }
  }
  return {
    ok: true,
    forceDemo: row.forceDemo === true,
    input: {
      network,
      group,
      receivers,
      notes: row.notes,
      pseudonymize: row.pseudonymize !== false,
      includeAddresses: row.includeAddresses === true,
      proposedTransfers,
    },
  };
}
