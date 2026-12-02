import { createHash } from "node:crypto";
import { VERDICT_SCHEMA } from "../schema";
import { ADJUDICATION_PAYLOAD_VERSION } from "./adjudicationPayload";
import { GRAPH2_INPUT_SCHEMA_V2 } from "./graph2InputSchema";
import { ADJUDICATION_GRAPH_NAME, ADJUDICATION_GRAPH_PROMPT, GRAPH_MODEL_PLAN, TRIAGE_GRAPH_NAME, TRIAGE_GRAPH_PROMPT } from "./prompts";
import { TRIAGE_SCHEMA } from "./schema";

/** Bump when a prompt, schema, payload shape or gate rule changes. */
export const GRAPH_DEFINITION_VERSION = "2026-12-02.2";

export type GraphDefinitionRef = {
  role: "triage" | "adjudication";
  graphId: string;
  name: string;
  definitionVersion: string;
  /** sha256 of the prompt text kept in this repo (what was pasted into the console). */
  promptSha256: string;
  inputSchemaVersion: string;
  inputSchemaSha256: string | null;
  outputSchemaSha256: string;
  agentModel: string;
  /**
   * The console is the runtime source of truth. These hashes describe the repo copy; the console
   * graph can drift if someone edits it there, and the app cannot read it back without a browser session.
   */
  note: string;
};

export function sha256(value: unknown): string {
  const text = typeof value === "string" ? value : stableJson(value);
  return createHash("sha256").update(text).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(row[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const NOTE = "Hashes cover the repo copy of the prompt and schemas. The SERV console graph is the runtime definition and is not read back.";

export function graphDefinitions(ids: { triage: string; adjudication: string }): { triage: GraphDefinitionRef; adjudication: GraphDefinitionRef } {
  return {
    triage: {
      role: "triage",
      graphId: ids.triage,
      name: TRIAGE_GRAPH_NAME,
      definitionVersion: GRAPH_DEFINITION_VERSION,
      promptSha256: sha256(TRIAGE_GRAPH_PROMPT),
      inputSchemaVersion: "serv-packet-v1",
      inputSchemaSha256: null,
      outputSchemaSha256: sha256(TRIAGE_SCHEMA),
      agentModel: GRAPH_MODEL_PLAN.triage.agentModel,
      note: NOTE,
    },
    adjudication: {
      role: "adjudication",
      graphId: ids.adjudication,
      name: ADJUDICATION_GRAPH_NAME,
      definitionVersion: GRAPH_DEFINITION_VERSION,
      promptSha256: sha256(ADJUDICATION_GRAPH_PROMPT),
      inputSchemaVersion: ADJUDICATION_PAYLOAD_VERSION,
      inputSchemaSha256: sha256(GRAPH2_INPUT_SCHEMA_V2),
      outputSchemaSha256: sha256(VERDICT_SCHEMA),
      agentModel: GRAPH_MODEL_PLAN.adjudication.agentModel,
      note: NOTE,
    },
  };
}
