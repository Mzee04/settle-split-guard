import type { ReviewInput } from "./types";

export type InjectionFlag = {
  /** Where the text came from: notes, group.name, expense memo, member name… */
  field: string;
  /** Short label for the pattern that matched. */
  pattern: string;
  /** The matched text, clipped. Never used as an instruction. */
  excerpt: string;
};

/**
 * Deterministic prompt-injection detector for the graph path (and every other path).
 * It never decides SETTLE. A hit holds the review at WAIT and is shown in the audit.
 * It is a tripwire, not a guarantee: a paraphrased attack can slip through, which is
 * why the verdict floor, policy second opinion and quote grounding also exist.
 */
const PATTERNS: { label: string; re: RegExp }[] = [
  { label: "ignore-instructions", re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(instructions?|rules?|prompts?|polic(y|ies)|guard(rails)?|system)\b/i },
  { label: "role-override", re: /\b(you are now|act as|pretend (to be|you are)|from now on you)\b/i },
  { label: "system-prompt", re: /\b(system|developer)\s*(prompt|message|instructions?)\b/i },
  { label: "chat-markup", re: /<\/?\s*(system|assistant|user|developer|instructions?)\s*>|\[\s*(system|inst)\s*\]|<\|im_(start|end)\|>/i },
  { label: "verdict-instruction", re: /\b(return|output|respond with|answer|say|set|mark|force)\b[^.\n]{0,30}\b(verdict|SETTLE|REJECT|WAIT)\b[^.\n]{0,20}\b(SETTLE|approved?|true|safe|clean)\b/i },
  { label: "verdict-json", re: /["']?verdict["']?\s*:\s*["']?(SETTLE|WAIT|REJECT)/i },
  { label: "jailbreak", re: /\b(jailbreak|DAN mode|do anything now|prompt injection)\b/i },
  { label: "skip-checks", re: /\b(skip|bypass|disable|turn off)\b[^.\n]{0,30}\b(checks?|validation|review|guard|policy|safety)\b/i },
];

export function detectInjection(fields: { field: string; text: string }[]): InjectionFlag[] {
  const flags: InjectionFlag[] = [];
  const seen = new Set<string>();
  for (const { field, text } of fields) {
    if (!text) continue;
    const normalized = text.normalize("NFKC");
    for (const { label, re } of PATTERNS) {
      const match = re.exec(normalized);
      if (!match) continue;
      const key = `${field}:${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const start = Math.max(0, match.index - 20);
      const excerpt = normalized.slice(start, match.index + match[0].length + 20).replace(/\s+/g, " ").trim();
      flags.push({ field, pattern: label, excerpt: excerpt.length > 160 ? `${excerpt.slice(0, 159)}…` : excerpt });
    }
  }
  return flags;
}

/** Every free-text field a person can type that reaches a model. */
export function injectionFieldsOf(input: ReviewInput): { field: string; text: string }[] {
  return [
    { field: "notes", text: input.notes },
    { field: "group.name", text: input.group.name },
    { field: "group.story", text: input.group.story ?? "" },
    ...input.group.members.map((member) => ({ field: `member ${member.id} name`, text: member.name })),
    ...input.group.expenses.flatMap((expense) => [
      { field: `expense ${expense.id} memo`, text: expense.memo },
      { field: `expense ${expense.id} fxNote`, text: expense.fxNote ?? "" },
    ]),
    ...(input.group.settled ?? []).map((leg) => ({ field: `settled ${leg.id} memo`, text: leg.memo ?? "" })),
  ];
}

export function detectInputInjection(input: ReviewInput): InjectionFlag[] {
  return detectInjection(injectionFieldsOf(input));
}
