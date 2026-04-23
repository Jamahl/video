import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(__dirname, "./"),
      // React's `server-only` marker throws on any non-RSC import. Stub it so
      // vitest can exercise server-side modules (env, storage, repo helpers,
      // etc.) under a plain Node environment.
      "server-only": resolve(__dirname, "./test/stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.next/**", ".worktrees/**"],
  },
});
