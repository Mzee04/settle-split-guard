import { readFileSync } from "node:fs";
import path from "node:path";
import Ajv from "ajv";
import { describe, expect, it } from "vitest";
import { runPolicy } from "../../domain/policy";
import { CLEAN_REVIEW, LEAK_REVIEW, LISBON_REVIEW } from "../../domain/sample";
import type { ReviewInput } from "../../domain/types";
import { buildServPacket, serializeGraphPacket } from "../packet";
import { serializeAdjudicationInput } from "./adjudicationPayload";
import { localTriage } from "./triage";

const schema = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../../docs/graph2-input-schema.json"), "utf8"),
) as object;
const validate = new Ajv({ allErrors: true, strict: true }).compile(schema);

function payloadFor(input: ReviewInput) {
  const packet = serializeGraphPacket(buildServPacket(input, runPolicy(input).findings).packet);
  return { packet, triage: localTriage(packet), body: serializeAdjudicationInput(packet, localTriage(packet)) };
}

describe("Graph 2 adjudication payload", () => {
  it("conforms to docs/graph2-input-schema.json for every built-in sample", () => {
    for (const [name, input] of Object.entries({ lisbon: LISBON_REVIEW, clean: CLEAN_REVIEW, leak: LEAK_REVIEW })) {
      const { body } = payloadFor(input);
      const ok = validate(body);
      expect(ok, `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);
    }
  });

  it("uses only schema keys and remaps expenses, findings, notes, and triage", () => {
    const { packet, body } = payloadFor(LISBON_REVIEW);
    expect(Object.keys(body).sort()).toEqual(["packet", "triage"]);
    expect(Object.keys(body.packet).sort()).toEqual([
      "expenses",
      "localFindings",
      "network",
      "notes",
      "people",
      "transfers",
    ]);
    expect(body.packet).not.toHaveProperty("groupName");
    expect(body.packet).not.toHaveProperty("addressesIncluded");
    expect(body.packet).not.toHaveProperty("namesPseudonymized");

    expect(body.packet.expenses.map((expense) => expense.id)).toEqual(["exp-0", "exp-1", "exp-2"]);
    expect(body.packet.expenses[0]?.shares.every((share) => Number.isInteger(share.amountCents))).toBe(true);
    expect(JSON.stringify(body.packet.expenses)).not.toContain('"cents"');
    expect(JSON.stringify(body.packet.expenses)).not.toContain('"memo"');

    expect(Array.isArray(body.packet.notes)).toBe(true);
    expect(body.packet.notes.length).toBeGreaterThan(0);
    expect(body.packet.notes.every((line) => typeof line === "string" && line.length > 0)).toBe(true);
    expect(body.packet.notes).toEqual(packet.notes.split(/\n/).map((line) => line.trim()).filter(Boolean));

    for (const finding of body.packet.localFindings) {
      expect(Object.keys(finding).sort()).toEqual(["hard", "id", "message", "severity"]);
      expect(finding.message.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(body.packet.localFindings)).not.toContain('"title"');
    expect(JSON.stringify(body.packet.localFindings)).not.toContain('"detail"');

    expect(Object.keys(body.triage).sort()).toEqual([
      "disputeSignals",
      "fairnessCandidates",
      "hardFailureIds",
      "packetValid",
      "riskTier",
      "route",
      "validationErrors",
      "warningIds",
    ]);
    for (const signal of body.triage.disputeSignals) {
      expect(Object.keys(signal).sort()).toEqual(["expenseId", "person", "quote"]);
      expect(signal.expenseId).toMatch(/^exp-\d+$/);
    }
    // Daniel's hotel denial should land on the hotel expense (id follows packet expense order).
    const hotel = body.triage.disputeSignals.find((signal) => /didn'?t stay/i.test(signal.quote));
    const hotelIndex = packet.expenses.findIndex((expense) => /hotel/i.test(expense.memo));
    expect(hotelIndex).toBeGreaterThanOrEqual(0);
    expect(hotel?.expenseId).toBe(`exp-${hotelIndex}`);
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
    const codes = new Set((validate.errors ?? []).map((error) => error.keyword));
    expect(codes.has("additionalProperties") || codes.has("type")).toBe(true);
  });
});
