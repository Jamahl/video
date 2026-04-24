// Pure helper — builds the user message that triggers the `generate_video`
// tool. Lives in its own file so the reducer/tests don't have to import any
// Base-UI / client-only modules.

export type GenerateFormValues = {
  prompt: string;
  aspect: "9:16" | "1:1" | "16:9" | "4:5";
  duration: number;
  tier: "wan-2.2" | "kling-2.1" | "veo-3";
};

export function buildGeneratePrompt(values: GenerateFormValues): string {
  const prompt = values.prompt.trim();
  const clamped = Math.min(12, Math.max(1, Math.round(values.duration)));
  return `Generate a ${clamped}s ${values.aspect} clip with ${values.tier}: ${prompt}`;
}
