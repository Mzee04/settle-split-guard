import Ajv, { type ErrorObject, type ValidateFunction } from "ajv";
import { VERDICT_SCHEMA } from "../schema";
import { TRIAGE_SCHEMA } from "./schema";

/**
 * Strict output validation for both graphs. No coercion, no defaults, no extra keys:
 * a string "true" is not a boolean and a missing field is not filled in.
 */
const ajv = new Ajv({ allErrors: true, strict: true, coerceTypes: false, useDefaults: false, removeAdditional: false });

const validators: Record<"triage" | "verdict", ValidateFunction> = {
  triage: ajv.compile(TRIAGE_SCHEMA),
  verdict: ajv.compile(VERDICT_SCHEMA),
};

/** Thrown when a graph returns JSON that does not match its declared output schema. Retryable, but bounded. */
export class GraphSchemaError extends Error {
  readonly graph: "triage" | "verdict";
  readonly errors: string[];
  constructor(graph: "triage" | "verdict", errors: string[]) {
    super(`${graph === "triage" ? "Triage graph" : "Adjudication graph"} output failed schema validation: ${errors.slice(0, 4).join("; ")}`);
    this.name = "GraphSchemaError";
    this.graph = graph;
    this.errors = errors;
  }
}

export function parseGraphJson(text: string, graph: "triage" | "verdict"): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/i, "").trim();
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    throw new GraphSchemaError(graph, ["did not return JSON"]);
  }
  const validate = validators[graph];
  if (!validate(value)) throw new GraphSchemaError(graph, formatErrors(validate.errors));
  return value;
}

function formatErrors(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((error) => {
    const where = error.instancePath || "(root)";
    const extra = error.keyword === "additionalProperties" ? ` "${String((error.params as { additionalProperty?: string }).additionalProperty)}"` : "";
    return `${where} ${error.message ?? error.keyword}${extra}`;
  });
}
