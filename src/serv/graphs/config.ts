import { isGraphId } from "./client";
import type { GraphIds } from "./pipeline";

export type GraphConfig =
  | { state: "off" }
  | { state: "ok"; ids: GraphIds }
  | { state: "error"; error: string };

/**
 * Graph Sharding is on only when both ids are set, well formed and different.
 * Half a config is an explicit error, never a silent fall back to the single-call path:
 * an operator who set one id expects the two-graph review, and should find out it is broken.
 */
export function graphConfigFromEnv(env: Record<string, string | undefined> = process.env): GraphConfig {
  const triage = env.SERV_GRAPH_TRIAGE_ID?.trim() ?? "";
  const adjudication = env.SERV_GRAPH_ADJUDICATION_ID?.trim() ?? "";
  if (!triage && !adjudication) return { state: "off" };
  const problems: string[] = [];
  if (!triage) problems.push("SERV_GRAPH_TRIAGE_ID is not set");
  else if (!isGraphId(triage)) problems.push("SERV_GRAPH_TRIAGE_ID is not a gr_… graph id");
  if (!adjudication) problems.push("SERV_GRAPH_ADJUDICATION_ID is not set");
  else if (!isGraphId(adjudication)) problems.push("SERV_GRAPH_ADJUDICATION_ID is not a gr_… graph id");
  if (problems.length === 0 && triage === adjudication) problems.push("SERV_GRAPH_TRIAGE_ID and SERV_GRAPH_ADJUDICATION_ID are the same graph");
  if (problems.length > 0) return { state: "error", error: `Graph Sharding is misconfigured: ${problems.join("; ")}.` };
  return { state: "ok", ids: { triage, adjudication } };
}

/** Both ids when the config is complete, otherwise null. Use graphConfigFromEnv to see why. */
export function graphIdsFromEnv(env: Record<string, string | undefined> = process.env): GraphIds | null {
  const config = graphConfigFromEnv(env);
  return config.state === "ok" ? config.ids : null;
}
