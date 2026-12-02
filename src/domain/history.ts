import { MAX_SETTLE_CENTS, formatUsd } from "./money";
import type { Group, SettledLeg } from "./ledger";
import type { Finding } from "./types";

/** A BCH transaction id: 32 bytes, hex. */
export const TXID_PATTERN = /^[0-9a-f]{64}$/i;

/**
 * Evidence class of one historical settlement leg.
 * - `demo`: a Settlemany demo leg, never applied to balances.
 * - `txid-referenced`: carries a well-formed txid. This guard does NOT look the txid up
 *   on-chain, so it is still a claim, only a checkable one.
 * - `unverified-claim`: no txid at all. It reduces balances on trust alone.
 * Nothing is ever labeled "verified on-chain" here, because nothing is verified on-chain here.
 */
export type SettledEvidence = "demo" | "txid-referenced" | "unverified-claim";

export function settledEvidence(leg: SettledLeg): SettledEvidence {
  if (leg.demo) return "demo";
  return leg.txid && TXID_PATTERN.test(leg.txid) ? "txid-referenced" : "unverified-claim";
}

/** Structural errors that make the history unusable (import rejects these; policy hard-fails them). */
export function settledLegErrors(group: Pick<Group, "members" | "settled">): string[] {
  const errors: string[] = [];
  const known = new Set(group.members.map((member) => member.id));
  const ids = new Set<string>();
  const txids = new Set<string>();
  for (const leg of group.settled ?? []) {
    const label = `Settlement ${leg.id || "(no id)"}`;
    if (!leg.id) errors.push("A historical settlement has no id.");
    else if (ids.has(leg.id)) errors.push(`${label} appears more than once.`);
    ids.add(leg.id);
    if (!Number.isSafeInteger(leg.usdCents) || leg.usdCents <= 0) errors.push(`${label} needs a positive whole-cent amount.`);
    else if (leg.usdCents > MAX_SETTLE_CENTS) errors.push(`${label} is larger than ${formatUsd(MAX_SETTLE_CENTS)}.`);
    if (!known.has(leg.fromId)) errors.push(`${label} is paid by someone who is not in this group.`);
    if (!known.has(leg.toId)) errors.push(`${label} is paid to someone who is not in this group.`);
    if (leg.fromId === leg.toId) errors.push(`${label} pays a person to themselves.`);
    if (leg.txid !== undefined && leg.txid !== null && leg.txid !== "") {
      if (!TXID_PATTERN.test(leg.txid)) errors.push(`${label} has a transaction reference that is not a 64-character hex txid.`);
      else if (!leg.demo) {
        const key = leg.txid.toLowerCase();
        // One transaction can carry several outputs, so a shared txid is allowed only between different payees.
        const pair = `${key}:${leg.fromId}:${leg.toId}`;
        if (txids.has(pair)) errors.push(`${label} reuses a txid already claimed for the same payer and payee.`);
        txids.add(pair);
      }
    }
  }
  return errors;
}

/** Policy findings for the settlement history. */
export function checkHistory(group: Group): Finding[] {
  const legs = group.settled ?? [];
  if (legs.length === 0) return [];
  const errors = settledLegErrors(group);
  if (errors.length > 0) {
    return [
      {
        id: "history-invalid",
        check: "math",
        severity: "fail",
        hard: true,
        title: "The settlement history is not valid",
        detail: errors.slice(0, 6).join(" "),
      },
    ];
  }
  const findings: Finding[] = [];
  const unverified = legs.filter((leg) => settledEvidence(leg) === "unverified-claim");
  const referenced = legs.filter((leg) => settledEvidence(leg) === "txid-referenced");
  if (unverified.length > 0) {
    const cents = unverified.reduce((sum, leg) => sum + leg.usdCents, 0);
    findings.push({
      id: "history-unverified",
      check: "math",
      severity: "warn",
      hard: false,
      title: `${unverified.length} past payment${unverified.length === 1 ? "" : "s"} reduce balances without a transaction reference`,
      detail: `${formatUsd(cents)} of earlier settlements is a historical claim with no txid. Confirm with the people involved that it was really paid before anyone signs.`,
      amountCents: cents,
    });
  }
  if (referenced.length > 0) {
    findings.push({
      id: "history-txid",
      check: "math",
      severity: "info",
      hard: false,
      title: `${referenced.length} past payment${referenced.length === 1 ? "" : "s"} carry a txid`,
      detail: "Each txid is well formed. This guard does not look transactions up on-chain, so they are recorded as referenced, not verified.",
    });
  }
  return findings;
}
