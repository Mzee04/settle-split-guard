import type { UnsupportedClaim } from "./claims";
import type { AuditRecord, HumanOverride, Verdict } from "./types";

const RANK: Record<Verdict, number> = { SETTLE: 0, WAIT: 1, REJECT: 2 };

export type CombinedVerdict = {
  finalVerdict: Verdict;
  disagreement: boolean;
  disagreementReason: string | null;
  confidencePercent: number;
  finalSummary: string;
};

export type CombineOptions = {
  /** Regex-detected hard-fact claims. Annotation only: they never move the verdict by themselves. */
  unsupportedClaims?: UnsupportedClaim[];
  /** Structured: fairness items, an unresolved dispute, or any destination note in the opinion. */
  servHasNonHardConcern?: boolean;
  policyHasHardFailure?: boolean;
};

/**
 * The final verdict is the more cautious of SERV and the deterministic policy.
 * SERV cannot overrule a failed hard rule, and a destination warning holds the
 * group at WAIT even if the model says SETTLE.
 * A SERV REJECT with no hard failure behind it is unsupported (structurally, not by regex):
 * it is capped at WAIT when the opinion carries a structured concern, else at the policy verdict.
 */
export function combineVerdicts(
  policyVerdict: Verdict,
  policySummary: string,
  servVerdict: Verdict,
  servConfidence: number,
  servSummary: string,
  options: CombineOptions = {},
): CombinedVerdict {
  const unsupported = options.unsupportedClaims ?? [];
  const effectiveServ = structuredServVerdict(
    servVerdict,
    policyVerdict,
    options.servHasNonHardConcern === true,
    options.policyHasHardFailure === true,
  );
  const blocked = RANK[servVerdict] > RANK[effectiveServ];
  const disagreement = policyVerdict !== effectiveServ || blocked;
  const finalVerdict = RANK[policyVerdict] >= RANK[effectiveServ] ? policyVerdict : effectiveServ;
  let confidencePercent = clamp(servConfidence);
  if (disagreement && RANK[finalVerdict] > RANK[servVerdict]) {
    confidencePercent = finalVerdict === "REJECT" ? Math.min(confidencePercent, 40) : Math.min(confidencePercent, 55);
  }
  if (blocked) confidencePercent = Math.min(confidencePercent, 55);
  const claimList = unsupported.map((claim) => claim.fact).join(", ");
  const disagreementReason = blocked
    ? `SERV said ${servVerdict}, but no deterministic hard rule failed, so a REJECT is unsupported by policy and does not raise the verdict${claimList ? ` (it cited ${claimList})` : ""}. The policy said ${policyVerdict}. The final verdict is ${finalVerdict}.`
    : disagreement
      ? `SERV said ${servVerdict}. The deterministic policy said ${policyVerdict}. The final verdict is ${finalVerdict}, the more cautious of the two. A model cannot overrule a failed hard rule.`
      : null;
  const finalSummary = disagreement ? `${servSummary} Second opinion: ${policySummary}` : servSummary;
  return { finalVerdict, disagreement, disagreementReason, confidencePercent, finalSummary };
}

/**
 * Structured check of a SERV verdict. REJECT is reserved for hard failures, which only the
 * deterministic policy decides. Without one, REJECT drops to WAIT (if the opinion carries a
 * structured fairness, dispute or destination concern) or to the policy verdict.
 * SETTLE and WAIT are never lowered here: lowering caution on the strength of a text pattern is
 * exactly what this replaces.
 */
export function structuredServVerdict(
  servVerdict: Verdict,
  policyVerdict: Verdict,
  servHasNonHardConcern: boolean,
  policyHasHardFailure: boolean,
): Verdict {
  if (servVerdict !== "REJECT" || policyHasHardFailure) return servVerdict;
  const cap: Verdict = servHasNonHardConcern ? "WAIT" : policyVerdict;
  return RANK[cap] < RANK.REJECT ? cap : servVerdict;
}

/** @deprecated Kept for callers of the old name. The regex flag no longer matters. */
export function servVerdictAfterUnsupportedClaims(
  servVerdict: Verdict,
  policyVerdict: Verdict,
  _hasUnsupportedClaim: boolean,
  servHasNonHardConcern: boolean,
  policyHasHardFailure: boolean,
): Verdict {
  return structuredServVerdict(servVerdict, policyVerdict, servHasNonHardConcern, policyHasHardFailure);
}

export function handoffAllowed(record: Pick<AuditRecord, "finalVerdict" | "humanOverride">): boolean {
  if (record.finalVerdict === "SETTLE") return true;
  if (record.finalVerdict === "WAIT" && record.humanOverride) return true;
  return false;
}

export function applyHumanOverride(
  record: AuditRecord,
  override: { name: string; reason: string; at: string },
): AuditRecord {
  if (record.finalVerdict !== "WAIT") {
    throw new Error("A human override is only recorded when the verdict is WAIT. REJECT stays closed.");
  }
  const name = override.name.trim();
  const reason = override.reason.trim();
  if (name.length < 2) throw new Error("Write the name of the person who is overriding.");
  if (reason.length < 8) throw new Error("Write a short reason. The audit has to show why a person continued.");
  const humanOverride: HumanOverride = { at: override.at, name, reason, from: "WAIT" };
  return { ...record, humanOverride };
}

export function settlemanyHandoff(groupId: string): string {
  return `https://mzee04.github.io/settlemany/#/group/${encodeURIComponent(groupId)}`;
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}
