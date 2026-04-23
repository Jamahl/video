// Sub-agent prompt E.3.3 — Vision verifier. Powers verify_edit.

export type VisionVerifierContext = {
  instruction: string;
  mask_preview_url?: string;
};

export function visionVerifierPrompt(ctx: VisionVerifierContext): string {
  return `You are judging whether a video edit was successful. You are shown:
- The original keyframes (sampled from the source video)
- The edited keyframes (sampled from the edit output at matching timestamps)
- The user's instruction: ${ctx.instruction}
- The masked region (optional): ${ctx.mask_preview_url ?? "n/a"}

Score 1-5:
5 — Edit applied cleanly, nothing unintended changed, temporally consistent.
4 — Edit applied, minor artifact or slight inconsistency, shippable.
3 — Edit partially applied OR acceptable with visible issues.
2 — Edit barely applied OR significant unintended changes.
1 — Edit failed OR clip is broken.

Auto-retry threshold: <4. Respond with strict JSON:
{ "score": int 1-5, "notes": "one sentence on what you saw", "verdict": "pass"|"fail" }

verdict="pass" if score >= 4, "fail" otherwise.`;
}
