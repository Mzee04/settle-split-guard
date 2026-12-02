import { isGraphId } from "./client";
import type { GraphIds } from "./pipeline";

/** Both graph ids must be set (from the SERV console) for the sharded path to run. */
export function graphIdsFromEnv(env: Record<string, string | undefined> = process.env): GraphIds | null {
  const triage = env.SERV_GRAPH_TRIAGE_ID?.trim();
  const adjudication = env.SERV_GRAPH_ADJUDICATION_ID?.trim();
  if (!isGraphId(triage) || !isGraphId(adjudication)) return null;
  return { triage, adjudication };
}
