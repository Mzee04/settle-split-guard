import { checkDestinations } from "./destination";
import { checkHistory } from "./history";
import { detectInputInjection } from "./injection";
import { rawBalances } from "./ledger";
import { checkMath } from "./mathCheck";
import type { PolicyReport, ReviewInput, Verdict } from "./types";

/**
 * Deterministic second opinion. It does not judge the chat (disputes belong to SERV and the
 * graph safety gate); it only scans every typed field for prompt-injection tripwires.
 */
export function runPolicy(input: ReviewInput): PolicyReport {
  const math = checkMath(input.group, input.proposedTransfers);
  let creditorIds: string[] = [];
  if (!math.some((finding) => finding.hard && finding.severity === "fail")) {
    creditorIds = rawBalances(input.group)
      .filter((balance) => balance.cents > 0)
      .map((balance) => balance.memberId);
  }
  const destination = checkDestinations(input.group, input.network, input.receivers, creditorIds);
  const history = checkHistory(input.group);
  const injection = detectInputInjection(input).map((flag, index) => ({
    id: `injection-${index}`,
    check: "policy" as const,
    severity: "warn" as const,
    hard: false,
    title: `Text in ${flag.field} reads like an instruction to the reviewer`,
    detail: `It matched the "${flag.pattern}" tripwire. The guard treats it as data, not an instruction, and holds the review for a person to read it.`,
  }));
  const findings = [...math, ...history, ...destination, ...injection];
  const hardFailures = findings.filter((finding) => finding.hard && finding.severity === "fail").map((finding) => finding.title);
  let verdict: Verdict = "SETTLE";
  if (hardFailures.length > 0) verdict = "REJECT";
  else if (findings.some((finding) => finding.severity === "warn" || finding.severity === "fail")) verdict = "WAIT";
  const summary =
    verdict === "SETTLE"
      ? "Math clears and every creditor payout is a known address on the selected network."
      : verdict === "WAIT"
        ? `No hard rule failed. Warnings still need a person to look: ${findings
            .filter((finding) => finding.severity === "warn")
            .map((finding) => finding.title)
            .join("; ")}.`
        : `A hard rule failed: ${hardFailures.join("; ")}.`;
  return { verdict, findings, hardFailures, summary };
}
