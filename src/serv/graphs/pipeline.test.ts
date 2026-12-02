import { describe, expect, it } from "vitest";
import { runPolicy } from "../../domain/policy";
import { CLEAN_REVIEW, LEAK_REVIEW, LISBON_REVIEW } from "../../domain/sample";
import type { ReviewInput } from "../../domain/types";
import { buildServPacket, serializeGraphPacket } from "../packet";
import { buildAudit } from "../review";
import { SERV_BASE_URL } from "../prompt";
import { isGraphId, type GraphRunner } from "./client";
import { graphIdsFromEnv } from "./config";
import { requestShardedOpinion } from "./pipeline";
import { ADJUDICATION_GRAPH_PROMPT, TRIAGE_GRAPH_PROMPT } from "./prompts";
import { localTriage, parseTriage, reconcileTriage } from "./triage";

const IDS = { triage: "gr_triage_test", adjudication: "gr_adjudicate_test" };
const noSleep = { sleep: async () => {} };

function packetFor(input: ReviewInput) {
  const policy = runPolicy(input);
  return { policy, packet: buildServPacket(input, policy.findings).packet };
}

const verdict = (v: "SETTLE" | "WAIT" | "REJECT", extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    verdict: v,
    confidencePercent: v === "SETTLE" ? 90 : v === "WAIT" ? 70 : 95,
    summary: `Graph says ${v}.`,
    fairness: [],
    disputes: [],
    destinationNotes: [],
    reasonTrail: [
      { step: "Triage", because: "tier from graph 1" },
      { step: "Decision rules", because: "script step" },
      { step: "Audit", because: "quality check" },
    ],
    ...extra,
  });

/** A fake runner that echoes the triage the graph would produce, optionally loosened. */
function fakeRunner(opts: { loosenTriage?: boolean; adjudication: (input: unknown) => string; badFirst?: boolean }) {
  const calls: { graphId: string; input: unknown }[] = [];
  let bad = opts.badFirst ?? false;
  const run: GraphRunner = async (graphId, input) => {
    calls.push({ graphId, input });
    if (graphId === IDS.triage) {
      if (bad) {
        bad = false;
        return { text: "not json", responseId: "resp_bad", requestId: null, usage: null };
      }
      const local = localTriage(input as never);
      const triage = opts.loosenTriage
        ? { ...local, hardFailureIds: [], warningIds: [], riskTier: "CLEAN", route: "FAST_PATH", disputeSignals: [] }
        : local;
      return { text: JSON.stringify(triage), responseId: "resp_t", requestId: "req_t", usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 } };
    }
    return { text: opts.adjudication(input), responseId: "resp_a", requestId: "req_a", usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 } };
  };
  return { run, calls };
}

describe("graph sharding prompts", () => {
  it("name every node type so generation splits into script, decision and agent steps", () => {
    for (const prompt of [TRIAGE_GRAPH_PROMPT, ADJUDICATION_GRAPH_PROMPT]) {
      expect(prompt).toMatch(/pure code, no model/);
      expect(prompt).toMatch(/\(decision\)/);
      expect(prompt).toMatch(/\(agent, /);
      expect(prompt).toMatch(/Return only this JSON object/);
    }
  });

  it("reads graph ids only when both are real gr_ ids", () => {
    expect(isGraphId("gr_abc123")).toBe(true);
    expect(isGraphId("gpt-5.4-mini")).toBe(false);
    expect(graphIdsFromEnv({ SERV_GRAPH_TRIAGE_ID: "gr_aaaa1", SERV_GRAPH_ADJUDICATION_ID: "" })).toBeNull();
    expect(graphIdsFromEnv({ SERV_GRAPH_TRIAGE_ID: "gr_aaaa1", SERV_GRAPH_ADJUDICATION_ID: "gr_bbbb2" })).toEqual({
      triage: "gr_aaaa1",
      adjudication: "gr_bbbb2",
    });
  });
});

describe("local triage (mirror of graph 1 script + decision steps)", () => {
  it("routes the one-cent leak to REJECT_PATH", () => {
    const { packet, policy } = packetFor(LEAK_REVIEW);
    const triage = localTriage(packet);
    expect(policy.hardFailures.length).toBeGreaterThan(0);
    expect(triage.riskTier).toBe("HARD_FAIL");
    expect(triage.route).toBe("REJECT_PATH");
    expect(triage.hardFailureIds.length).toBeGreaterThan(0);
  });

  it("routes Lisbon (lookalike address + chat denials) to REVIEW_PATH with dispute lines", () => {
    const triage = localTriage(packetFor(LISBON_REVIEW).packet);
    expect(triage.riskTier).toBe("NEEDS_CONFIRMATION");
    expect(triage.route).toBe("REVIEW_PATH");
    expect(triage.warningIds.some((id) => id.startsWith("dest-"))).toBe(true);
  });

  it("keeps the clean flat out of HARD_FAIL", () => {
    const triage = localTriage(packetFor(CLEAN_REVIEW).packet);
    expect(triage.hardFailureIds).toEqual([]);
    expect(triage.riskTier).not.toBe("HARD_FAIL");
  });

  it("refuses a graph triage that is looser than code", () => {
    const local = localTriage(packetFor(LEAK_REVIEW).packet);
    const loose = parseTriage(JSON.stringify({ ...local, hardFailureIds: [], riskTier: "CLEAN", route: "FAST_PATH" }));
    const { triage, corrections } = reconcileTriage(loose, local);
    expect(triage.riskTier).toBe("HARD_FAIL");
    expect(triage.route).toBe("REJECT_PATH");
    expect(corrections.length).toBeGreaterThan(0);
  });

  it("rejects malformed triage output", () => {
    expect(() => parseTriage("hello")).toThrow(/did not return JSON/);
    expect(() => parseTriage(JSON.stringify({ riskTier: "LOW", route: "FAST_PATH" }))).toThrow(/schema validation/);
  });
});

describe("graph packet serialization", () => {
  it("emits explicit null for omitted payout, saved address, person, and amountCents", () => {
    const { packet } = packetFor(LISBON_REVIEW);
    expect(packet.people.every((person) => person.payoutAddress === null && person.savedAddress === null)).toBe(true);
    const json = JSON.stringify(serializeGraphPacket(packet));
    expect(json).toContain('"payoutAddress":null');
    expect(json).toContain('"savedAddress":null');
    expect(json).toContain('"person":null');
    // open the payload and confirm no person object is missing the keys
    const parsed = JSON.parse(json) as ReturnType<typeof serializeGraphPacket>;
    for (const person of parsed.people) {
      expect(Object.keys(person).sort()).toEqual(["alias", "balanceCents", "payoutAddress", "savedAddress"]);
    }
    for (const finding of parsed.localFindings) {
      expect(finding).toHaveProperty("person");
      expect(finding).toHaveProperty("amountCents");
      expect(finding.person === null || typeof finding.person === "string").toBe(true);
      expect(finding.amountCents === null || Number.isInteger(finding.amountCents)).toBe(true);
    }
  });

  it("keeps real addresses when the review opts in", () => {
    const shown = buildServPacket({ ...LISBON_REVIEW, includeAddresses: true }, []).packet;
    const member3 = serializeGraphPacket(shown).people.find((person) => person.alias === "Member 3");
    expect(member3?.payoutAddress).toBeTruthy();
    expect(JSON.stringify(member3)).not.toContain('"payoutAddress":null');
  });
});

describe("two-graph pipeline", () => {
  it("feeds graph 1's reconciled triage into graph 2 and records both runs", async () => {
    const { packet } = packetFor(LISBON_REVIEW);
    const { run, calls } = fakeRunner({ adjudication: () => verdict("WAIT") });
    const result = await requestShardedOpinion(packet, IDS, run, noSleep);
    expect(calls.map((c) => c.graphId)).toEqual([IDS.triage, IDS.adjudication]);
    const second = calls[1]!.input as { packet: { notes: unknown; expenses: { id: string }[] }; triage: { route: string } };
    expect(Array.isArray(second.packet.notes)).toBe(true);
    expect(second.packet.expenses.map((expense) => expense.id)).toEqual(["exp-0", "exp-1", "exp-2"]);
    expect(second.triage.route).toBe("REVIEW_PATH");
    expect(JSON.stringify(second)).not.toContain("groupName");
    expect(result.opinion.verdict).toBe("WAIT");
    expect(result.graphs.map((g) => g.role)).toEqual(["triage", "adjudication"]);
    expect(result.usage?.totalTokens).toBe(430);
  });

  it("floors a loosened graph triage before graph 2 sees it", async () => {
    const { packet } = packetFor(LEAK_REVIEW);
    const { run, calls } = fakeRunner({ loosenTriage: true, adjudication: () => verdict("REJECT") });
    const result = await requestShardedOpinion(packet, IDS, run, noSleep);
    const second = calls[1]!.input as { triage: { riskTier: string; route: string } };
    expect(second.triage.riskTier).toBe("HARD_FAIL");
    expect(second.triage.route).toBe("REJECT_PATH");
    expect(result.triageCorrections.length).toBeGreaterThan(0);
    expect(result.graphs[0]!.summary).toMatch(/code corrected/);
  });

  it("retries a non-JSON triage body", async () => {
    const { packet } = packetFor(CLEAN_REVIEW);
    const { run, calls } = fakeRunner({ badFirst: true, adjudication: () => verdict("SETTLE") });
    const result = await requestShardedOpinion(packet, IDS, run, noSleep);
    expect(calls.filter((c) => c.graphId === IDS.triage)).toHaveLength(2);
    expect(result.opinion.verdict).toBe("SETTLE");
  });

  it("keeps the deterministic second opinion: a graph SETTLE on the leak still ends REJECT", async () => {
    const { packet } = packetFor(LEAK_REVIEW);
    const { run } = fakeRunner({ adjudication: () => verdict("SETTLE") });
    const result = await requestShardedOpinion(packet, IDS, run, noSleep);
    const audit = buildAudit(LEAK_REVIEW, result.opinion, {
      mode: "live",
      model: result.model,
      requestedAt: "2026-12-02T00:00:00.000Z",
      completedAt: "2026-12-02T00:00:01.000Z",
      responseId: result.responseId,
      usage: result.usage,
      shadowAgent: false,
      promptGuard: false,
      baseURL: SERV_BASE_URL,
      graphs: result.graphs,
      triageCorrections: result.triageCorrections,
    });
    expect(audit.finalVerdict).toBe("REJECT");
    // The server-side safety gate already raised Graph 2's SETTLE before the policy combine.
    expect(result.trace.gate.verdictBefore).toBe("SETTLE");
    expect(result.trace.gate.verdictAfter).toBe("REJECT");
    expect(audit.serv.graphs).toHaveLength(2);
  });
});
