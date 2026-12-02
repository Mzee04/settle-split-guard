import type { Group } from "./ledger";
import type { Transfer } from "./netting";
import type { InjectionFlag } from "./injection";
import type { AssociationRecord } from "../serv/graphs/adjudicationPayload";
import type { GraphDefinitionRef } from "../serv/graphs/definitions";
import type { GateRecord } from "../serv/graphs/safetyGate";
import type { RejectedSignal, Triage } from "../serv/graphs/triage";

export type NetworkId = "chipnet" | "mainnet";

export type Verdict = "SETTLE" | "WAIT" | "REJECT";

export type CheckId = "math" | "destination" | "fairness" | "dispute" | "policy";

export type Severity = "pass" | "info" | "warn" | "fail";

export type Finding = {
  id: string;
  check: CheckId;
  severity: Severity;
  hard: boolean;
  title: string;
  detail: string;
  person?: string;
  personId?: string;
  amountCents?: number;
  /** Present locally. Stripped from the SERV payload unless the user opts in. */
  address?: string;
};

export type ReviewInput = {
  network: NetworkId;
  group: Group;
  receivers: { memberId: string; address: string }[];
  notes: string;
  pseudonymize: boolean;
  includeAddresses: boolean;
  /** When set, these are the payments the group is about to sign. */
  proposedTransfers?: Transfer[];
};

export type ServFairness = {
  person: string;
  amountCents: number;
  reason: string;
};

export type ServDispute = {
  quote: string;
  person: string;
  unresolved: boolean;
  reason: string;
};

export type ServDestinationNote = {
  person: string;
  concern: string;
};

export type ReasonStep = {
  step: string;
  because: string;
};

export type ServOpinion = {
  verdict: Verdict;
  confidencePercent: number;
  summary: string;
  fairness: ServFairness[];
  disputes: ServDispute[];
  destinationNotes: ServDestinationNote[];
  reasonTrail: ReasonStep[];
};

export type PolicyReport = {
  verdict: Verdict;
  findings: Finding[];
  hardFailures: string[];
  summary: string;
};

export type HumanOverride = {
  at: string;
  name: string;
  reason: string;
  from: "WAIT";
};

export type ServMode = "live" | "demo-recorded" | "demo-stand-in";

export type ServCallMeta = {
  mode: ServMode;
  model: string;
  requestedAt: string;
  completedAt: string;
  responseId: string | null;
  usage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  } | null;
  shadowAgent: boolean;
  promptGuard: boolean;
  recordingId?: string;
  baseURL: string;
  /** Present when the review ran through SERV Graph Sharding (two composed graphs). */
  graphs?: GraphRunMeta[];
  /** Places where local code floored a looser graph triage. */
  triageCorrections?: string[];
  /** Full evidence trail of the two-graph run (graph path only). */
  graphTrace?: GraphTrace;
};

export type TokenUsage = {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
};

/** One HTTP attempt against one graph, successful or not. Failed attempts are kept so spend is never hidden. */
export type GraphAttempt = {
  role: "triage" | "adjudication";
  graphId: string;
  attempt: number;
  ok: boolean;
  /** Short error class, never the provider body. */
  error: string | null;
  status: number | null;
  requestId: string | null;
  responseId: string | null;
  durationMs: number;
  usage: TokenUsage | null;
};

export type DecisionStep = {
  stage: "Deterministic policy" | "Graph 1 triage" | "Local reconciliation" | "Graph 2 adjudication" | "Final server-side safety gate" | "Combined verdict";
  /** Verdict at this stage, or null for stages that route instead of deciding. */
  verdict: Verdict | null;
  outcome: string;
  evidence: string[];
};

export type GraphTrace = {
  payloadVersion: string;
  definitions: { triage: GraphDefinitionRef; adjudication: GraphDefinitionRef };
  deadlineMs: number;
  elapsedMs: number;
  attempts: GraphAttempt[];
  /** Sum over every attempt, including failed and retried ones. */
  usageAllAttempts: TokenUsage;
  injectionFlags: InjectionFlag[];
  rawTriage: Triage;
  localTriage: Triage;
  reconciledTriage: Triage;
  corrections: string[];
  rejectedSignals: RejectedSignal[];
  associations: AssociationRecord[];
  graph2InputSha256: string;
  graph2RawOpinion: ServOpinion;
  gate: GateRecord;
  decisionLadder: DecisionStep[];
};

export type GraphRunMeta = {
  role: "triage" | "adjudication";
  graphId: string;
  responseId: string | null;
  requestId: string | null;
  durationMs: number;
  summary: string;
};

export type Pseudonym = {
  memberId: string;
  name: string;
  alias: string;
};

export type ServPacket = {
  network: NetworkId;
  groupName: string;
  people: {
    alias: string;
    balanceCents: number;
    payoutAddress?: string | null;
    savedAddress?: string | null;
  }[];
  expenses: {
    memo: string;
    payer: string;
    usdCents: number;
    currency: string;
    splitMode: string;
    shares: { person: string; cents: number }[];
  }[];
  transfers: { from: string; to: string; amountCents: number }[];
  localFindings: {
    id: string;
    severity: Severity;
    hard: boolean;
    title: string;
    detail: string;
    person?: string | null;
    amountCents?: number | null;
  }[];
  notes: string;
  addressesIncluded: boolean;
  namesPseudonymized: boolean;
};

export type AuditRecord = {
  version: 1;
  id: string;
  createdAt: string;
  inputsHash: string;
  input: ReviewInput;
  packet: ServPacket;
  legend: Pseudonym[];
  checks: Finding[];
  policy: PolicyReport;
  serv: ServCallMeta & { opinion: ServOpinion };
  disagreement: boolean;
  disagreementReason: string | null;
  finalVerdict: Verdict;
  finalSummary: string;
  confidencePercent: number;
  reasonTrail: ReasonStep[];
  humanOverride: HumanOverride | null;
};
