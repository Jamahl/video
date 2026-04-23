import { describe, expect, it } from "vitest";
import { chatRequestSchema } from "./request";

describe("chatRequestSchema", () => {
  it("accepts a minimal user-only request", () => {
    const r = chatRequestSchema.safeParse({
      project_id: "p1",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(r.success).toBe(true);
  });

  it("accepts assistant + tool roles in history", () => {
    const r = chatRequestSchema.safeParse({
      project_id: "p1",
      video_id: "v1",
      messages: [
        { role: "user", content: "make it green" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "edit_region", arguments: "{}" },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "{\"ok\":true}" },
      ],
    });
    expect(r.success).toBe(true);
  });

  it("accepts attachments", () => {
    const r = chatRequestSchema.safeParse({
      project_id: "p1",
      messages: [{ role: "user", content: "look" }],
      attachments: [{ kind: "image", url: "https://example.com/a.png" }],
    });
    expect(r.success).toBe(true);
  });

  it("rejects empty messages array", () => {
    const r = chatRequestSchema.safeParse({
      project_id: "p1",
      messages: [],
    });
    expect(r.success).toBe(false);
  });

  it("rejects missing project_id", () => {
    const r = chatRequestSchema.safeParse({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(r.success).toBe(false);
  });

  it("rejects malformed attachments", () => {
    const r = chatRequestSchema.safeParse({
      project_id: "p1",
      messages: [{ role: "user", content: "hi" }],
      attachments: [{ kind: "image", url: "not-a-url" }],
    });
    expect(r.success).toBe(false);
  });
});
