// Sub-agent prompt E.3.1 — Intent structurer.
// Called inside edit_region to map free-form instruction → KARD edit spec.

export type IntentStructurerContext = {
  instruction: string;
  object_description: string;
  reference_image_url?: string;
};

export function intentStructurerPrompt(ctx: IntentStructurerContext): string {
  const ref = ctx.reference_image_url
    ? `Reference image URL: ${ctx.reference_image_url}`
    : "No reference image.";
  return `Input:
- instruction: ${ctx.instruction}
- object_description: ${ctx.object_description}
- ${ref}

Output JSON:
{
  edit_class: "color" | "material" | "identity_swap" | "removal" | "insertion" | "bg_replace",
  target_attribute: string,
  target_value: string,
  preserve_attributes: string[],
  confidence: number,
  requires_reference: boolean
}

Be terse. Do not rewrite the instruction; extract structure from it.`;
}
