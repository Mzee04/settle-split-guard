import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv from "ajv";
import { describe, expect, it } from "vitest";
import { runPolicy } from "../../domain/policy";
import { CLEAN_REVIEW, LEAK_REVIEW, LISBON_REVIEW } from "../../domain/sample";
import type { ReviewInput } from "../../domain/types";
import { buildServPacket, serializeGraphPacket } from "../packet";
import { associateDispute, associateFairness, buildAdjudicationInput, serializeAdjudicationInput, UNASSOCIATED } from "./adjudicationPayload";
import { GRAPH2_INPUT_SCHEMA_V2 } from "./graph2InputSchema";
import { localTriage, reconcileTriage } from "./triage";

const docsV2 = JSON.parse(readFileSync(path.resolve(__dirname, "../../../docs/graph2-input-schema.v2.json"), "utf8")) as object;
const docsV1 = JSON.parse(readFileSync(path.resolve(__dirname, "../../../docs/graph2-input-schema.json"), "utf8")) as object;
const ajv = new Ajv({ allErrors: true, strict: true });
const validate = ajv.compile(GRAPH2_INPUT_SCHEMA_V2);
const validateV1 = new Ajv({ allErrors: true, strict: true }).compile(docsV1);

function payloadFor(input: ReviewInput) {
  const packet = serializeGraphPacket(buildServPacket(input, runPolicy(input).findings).packet);
  const local = localTriage(packet);
  const triage = reconcileTriage(local, local).triage;
  return { packet, triage, body: serializeAdjudicationInput(packet, triage) };
}

describe("Graph 2 adjudication payload (graph2-input-v2)", () => {
  it("keeps docs/graph2-input-schema.v2.json identical to the schema the code validates against", () => {
    expect(docsV2).toEqual(GRAPH2_INPUT_SCHEMA_V2);
  });

  it("conforms to the v2 schema for every built-in sample", () => {
    for (const [name, input] of Object.entries({ lisbon: LISBON_REVIEW, clean: CLEAN_REVIEW, leak: LEAK_REVIEW })) {
      const { body } = payloadFor(input);
      expect(validate(body), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  it("preserves memo, payer, amounts, currency and split mode on every expense", () => {
    const { packet, body } = payloadFor(LISBON_REVIEW);
    expect(body.packet.expenses).toHaveLength(packet.expenses.length);
    body.packet.expenses.forEach((expense, index) => {
      const source = packet.expenses[index]!;
      expect(expense.id).toBe(`exp-${index}`);
      expect(expense.memo).toBe(source.memo);
      expect(expense.payer).toBe(source.payer);
      expect(expense.usdCents).toBe(source.usdCents);
      expect(expense.currency).toBe(source.currency);
      expect(expense.splitMode).toBe(source.splitMode);
      expect(expense.shares).toEqual(source.shares.map((share) => ({ person: share.person, amountCents: share.cents })));
    });
    // And the v1 inferred console schema would have rejected it: v2 is a real change, not a rename.
    expect(validateV1(body)).toBe(false);
  });

  it("preserves dispute kind and unresolved status, and fairness amounts", () => {
    const { packet } = payloadFor(LISBON_REVIEW);
    const triage = {
      ...localTriage(packet),
      disputeSignals: [{ quote: "I'll pay later", person: "Member 2", kind: "pay_later" as const, unresolved: false, source: "graph" as const }],
      fairnessCandidates: [{ person: "Member 3", amountCents: 12345, reason: "big share", source: "local" as const }],
    };
    const body = serializeAdjudicationInput(packet, triage);
    expect(body.triage.disputeSignals[0]).toMatchObject({ kind: "pay_later", unresolved: false });
    expect(body.triage.fairnessCandidates[0]).toMatchObject({ person: "Member 3", amountCents: 12345 });
  });

  it("ties Daniel's hotel denial to the hotel expense by memo", () => {
    const { packet, body } = payloadFor(LISBON_REVIEW);
    const hotel = body.triage.disputeSignals.find((signal) => /didn'?t stay/i.test(signal.quote));
    const hotelIndex = packet.expenses.findIndex((expense) => /hotel/i.test(expense.memo));
    expect(hotel?.expenseId).toBe(`exp-${hotelIndex}`);
    expect(hotel?.candidateExpenseIds).toEqual([`exp-${hotelIndex}`]);
  });

  it("never invents an expense association (no fallback to the first expense)", () => {
    const { body } = payloadFor(LISBON_REVIEW);
    const expenses = body.packet.expenses;
    // A quote that matches no memo, from someone who shares several expenses.
    const multi = expenses.flatMap((e) => e.shares.map((s) => s.person)).find((p, _i, all) => all.filter((x) => x === p).length > 1)!;
    const none = associateDispute({ quote: "something unrelated entirely", person: multi }, expenses);
    expect(none.expenseId).toBeNull();
    expect(none.association).toBe("ambiguous");
    expect(none.candidateExpenseIds.length).toBeGreaterThan(1);
    // Unknown person, no memo match: no association, no candidates.
    const nobody = associateDispute({ quote: "zzzz qqqq", person: "unknown" }, expenses);
    expect(nobody).toEqual({ expenseId: null, association: "none", candidateExpenseIds: [] });
    // Fairness is a group total unless the person has exactly one share.
    const fair = associateFairness(multi, expenses);
    expect(fair.expenseId).toBeNull();
    expect(fair.association).toBe("group-total");
    // On the wire the null becomes the explicit marker, never exp-0.
    const { packet } = payloadFor(LISBON_REVIEW);
    const { input, associations } = buildAdjudicationInput(packet, {
      ...localTriage(packet),
      disputeSignals: [{ quote: "zzzz qqqq", person: "unknown", kind: "amount", unresolved: true, source: "graph" }],
      fairnessCandidates: [],
    });
    expect(input.triage.disputeSignals[0]!.expenseId).toBe(UNASSOCIATED);
    expect(input.triage.disputeSignals[0]!.expenseId).not.toBe("exp-0");
    expect(associations[0]).toMatchObject({ signal: "dispute", expenseId: null, association: "none", source: "graph" });
  });

  it("keeps the exact v2 key set the deployed graph accepts", () => {
    const { body } = payloadFor(LISBON_REVIEW);
    expect(Object.keys(body).sort()).toEqual(["packet", "triage"]);
    expect(Object.keys(body.packet).sort()).toEqual(["expenses", "localFindings", "network", "notes", "people", "transfers"]);
    for (const signal of body.triage.disputeSignals) {
      expect(Object.keys(signal).sort()).toEqual(["candidateExpenseIds", "expenseId", "kind", "person", "quote", "unresolved"]);
    }
    for (const finding of body.packet.localFindings) {
      expect(Object.keys(finding).sort()).toEqual(["hard", "id", "message", "severity"]);
    }
  });

  it("turns empty notes into an empty array", () => {
    const { packet, triage } = payloadFor(CLEAN_REVIEW);
    const body = serializeAdjudicationInput({ ...packet, notes: "  \n  " }, triage);
    expect(body.packet.notes).toEqual([]);
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
  });

  it("rejects the Graph 1-shaped body that previously 502'd Graph 2", () => {
    const { packet, triage } = payloadFor(LEAK_REVIEW);
    expect(validate({ packet, triage })).toBe(false);
  });
});
