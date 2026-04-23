// Preload for CLI scripts under `scripts/intel/`.
//
// Production modules import the `server-only` sentinel to prevent client-side
// bundles from pulling in credentials. When we run a script under tsx/node
// (outside Next) the sentinel still throws. This preload redirects require
// resolution so `server-only` resolves to a no-op. Mirrors the vitest alias
// in vitest.config.ts.
//
// Use via:
//   NODE_OPTIONS="-r ./scripts/intel/preload-server-only.cjs" pnpm tsx scripts/...
/* eslint-disable @typescript-eslint/no-require-imports */
const Module = require("node:module");
const path = require("node:path");
/* eslint-enable @typescript-eslint/no-require-imports */

const stubPath = path.join(__dirname, "server-only-stub.cjs");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "server-only") return stubPath;
  return origResolve.call(this, request, ...rest);
};
