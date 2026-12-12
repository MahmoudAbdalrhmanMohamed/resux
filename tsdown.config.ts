import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/**/*.ts", "!src/**/*.test.ts"],
  root: "src",
  outDir: "dist",
  format: "esm",
  unbundle: true,
  // Declarations come from `tsc -b` (see the build script): its emit is byte-identical between two builds of the
  // same commit, where this pipeline's was not. tsdown emits the JavaScript only.
  dts: false,
  sourcemap: true,
  // The build script empties dist first, so tsc's declarations survive this step.
  clean: false,
  platform: "node",
  target: "node20",
  // Keep the package's established ESM contract (`.js` + `.d.ts`).
  // tsdown defaults to fixed `.mjs`/`.d.mts` for the Node platform unless
  // fixedExtension is disabled; being explicit here also protects the public
  // exports map and the compiler-adapter preparation step from that default.
  fixedExtension: false,
  outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
  deps: {
    neverBundle: true,
  },
});
