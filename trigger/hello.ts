import { task } from "@trigger.dev/sdk";

// Hello-world task (INF-4). Proves the Trigger.dev plumbing: task registry,
// deployment, run trigger from a Next.js API route, result retrieval.
export const helloTask = task({
  id: "hello",
  run: async (payload: { name?: string }) => {
    return { message: `hello ${payload.name ?? "world"}`, ts: new Date().toISOString() };
  },
});
