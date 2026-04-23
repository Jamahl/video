// Sub-agent prompt E.3.5 — Clarifier.

export type ClarifierContext = {
  user_message: string;
  describe_video_summary: string;
  ambiguity_reason: string;
};

export function clarifierPrompt(ctx: ClarifierContext): string {
  return `The user said: "${ctx.user_message}"
Video content: ${ctx.describe_video_summary}
Detected ambiguity: ${ctx.ambiguity_reason}

Ask ONE short question that, when answered, resolves the ambiguity. No preamble. No
hedging. Concrete and specific. Examples:

- "Which cup — the one on the desk or the one in her hand?"
- "Make the jacket a solid green, or keep its pattern and tint it green?"
- "Trim the first 3 seconds, or the last 3?"`;
}
