// Sub-agent prompt E.3.4 — Best-of-N judge. Deferred in prototype; present for post-prototype.

export type BestOfNJudgeContext = {
  instruction: string;
};

export function bestOfNJudgePrompt(ctx: BestOfNJudgeContext): string {
  return `You are picking the better of two video edits. Both attempted the same instruction
"${ctx.instruction}" on the same source clip. You see keyframes from candidate A and candidate B.

Pick the one that:
1. More faithfully applied the instruction.
2. Has fewer artifacts (flicker, bleed, identity drift).
3. Preserves the original subject better outside the edit target.

Respond:
{ "winner": "A" | "B", "reason": "one sentence" }`;
}
