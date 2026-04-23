// POST /api/chat request shape. Owned by ORC track.

import { z } from "zod";

// Matches a loose subset of the OpenAI ChatCompletionMessageParam union. We don't
// use OpenAI's exact zod-less type here because the wire format has to be validated
// before we trust it; we normalize to the SDK shape inside the loop.
export const chatMessageSchema = z.union([
  z.object({
    role: z.enum(["user", "system", "developer"]),
    content: z.union([
      z.string(),
      z.array(
        z.union([
          z.object({ type: z.literal("text"), text: z.string() }),
          z.object({
            type: z.literal("image_url"),
            image_url: z.object({ url: z.string().url() }),
          }),
        ]),
      ),
    ]),
  }),
  z.object({
    role: z.literal("assistant"),
    content: z.string().optional().nullable(),
    tool_calls: z
      .array(
        z.object({
          id: z.string(),
          type: z.literal("function"),
          function: z.object({
            name: z.string(),
            arguments: z.string(),
          }),
        }),
      )
      .optional(),
  }),
  z.object({
    role: z.literal("tool"),
    tool_call_id: z.string(),
    content: z.string(),
  }),
]);

export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const chatAttachmentSchema = z.object({
  kind: z.enum(["image", "video"]),
  url: z.string().url(),
  label: z.string().optional(),
});

export type ChatAttachment = z.infer<typeof chatAttachmentSchema>;

export const chatRequestSchema = z.object({
  project_id: z.string().min(1),
  video_id: z.string().min(1).optional(),
  messages: z.array(chatMessageSchema).min(1),
  attachments: z.array(chatAttachmentSchema).optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;
