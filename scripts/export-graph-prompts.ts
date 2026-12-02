// Writes the two graph system prompts to graphs/*.prompt.md for pasting into
// console.openserv.ai → Graphs → New graph. Run: npx tsx scripts/export-graph-prompts.ts
import { writeFileSync } from "node:fs";
import {
  ADJUDICATION_GRAPH_NAME,
  ADJUDICATION_GRAPH_PROMPT,
  GRAPH_MODEL_PLAN,
  TRIAGE_GRAPH_NAME,
  TRIAGE_GRAPH_PROMPT,
} from "../src/serv/graphs/prompts";

const header = (name: string, model: string) =>
  `<!-- Graph name: ${name}\n     Agent model at generation: ${model}\n     Paste everything below this comment as the system prompt. -->\n\n`;

writeFileSync("graphs/1-intake-triage.prompt.md", header(TRIAGE_GRAPH_NAME, GRAPH_MODEL_PLAN.triage.agentModel) + TRIAGE_GRAPH_PROMPT + "\n");
writeFileSync(
  "graphs/2-adjudication-audit.prompt.md",
  header(ADJUDICATION_GRAPH_NAME, `${GRAPH_MODEL_PLAN.adjudication.agentModel} (set Steps 3 and 5 to ${GRAPH_MODEL_PLAN.adjudication.smallAgentModel})`) +
    ADJUDICATION_GRAPH_PROMPT +
    "\n",
);
console.log("wrote graphs/1-intake-triage.prompt.md and graphs/2-adjudication-audit.prompt.md");
