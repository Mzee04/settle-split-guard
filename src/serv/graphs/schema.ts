/** Output schema of Graph 1. Graph 2's output schema is VERDICT_SCHEMA (src/serv/schema.ts). */
export const TRIAGE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["packetValid", "validationErrors", "hardFailureIds", "warningIds", "fairnessCandidates", "riskTier", "disputeSignals", "route"],
  properties: {
    packetValid: { type: "boolean" },
    validationErrors: { type: "array", items: { type: "string" } },
    hardFailureIds: { type: "array", items: { type: "string" } },
    warningIds: { type: "array", items: { type: "string" } },
    fairnessCandidates: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["person", "amountCents", "reason"],
        properties: { person: { type: "string" }, amountCents: { type: "integer" }, reason: { type: "string" } },
      },
    },
    riskTier: { type: "string", enum: ["HARD_FAIL", "NEEDS_CONFIRMATION", "CLEAN"] },
    disputeSignals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["quote", "person", "kind", "unresolved"],
        properties: {
          quote: { type: "string" },
          person: { type: "string" },
          kind: { type: "string", enum: ["denial", "amount", "pay_later"] },
          unresolved: { type: "boolean" },
        },
      },
    },
    route: { type: "string", enum: ["REJECT_PATH", "REVIEW_PATH", "FAST_PATH"] },
  },
} as const;
