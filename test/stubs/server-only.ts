// Vitest stub for the `server-only` marker package. The real module throws on
// any non-RSC import; in tests we run plain Node, so we replace it with an
// empty module via the alias declared in vitest.config.ts.
export {};
