import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readToolchain, toolchainVerdict, toolchainWarning } from "../scripts/lib/perf-toolchain.mjs";

// The perf gate measures whatever node_modules the checkout has. When that has drifted from package-lock.json the same
// commit reads a different number - Vue 3.5.47 against 3.5.48 is 2,107 B raw on 5e43b509 - so the report has to say
// which ruler produced the figures, and a checkout that is merely in a workspace layout has to say it cannot compare
// rather than call itself a mismatch. These cases pin all three states without needing a build.
function checkout({ vue, vite, lockVue = vue, lockVite = vite }: {
  vue: string;
  vite: string;
  lockVue?: string | null;
  lockVite?: string | null;
}): string {
  const root = mkdtempSync(path.join(tmpdir(), "perf-toolchain-"));
  const install = (name: string, version: string) => {
    mkdirSync(path.join(root, "node_modules", name), { recursive: true });
    writeFileSync(path.join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version }));
  };
  install("vue", vue);
  install("vite", vite);
  const packages: Record<string, { version: string }> = {};
  if (lockVue !== null) packages["node_modules/vue"] = { version: lockVue };
  if (lockVite !== null) packages["node_modules/vite"] = { version: lockVite };
  writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
  return root;
}

describe("the perf gate's toolchain row", () => {
  it("matches when both packages are the ones the lockfile pins, and warns about nothing", () => {
    const toolchain = readToolchain(checkout({ vue: "3.5.48", vite: "8.4.6" }));

    expect(toolchain.status).toBe("matches");
    expect(toolchainVerdict(toolchain)).toBe("matches package-lock.json");
    expect(toolchainWarning(toolchain)).toBeNull();
  });

  // The case that made the first version of this row useless: Vue matches the lock, Vite does not, and Vite's minifier
  // is what writes the chunk. Comparing Vue alone reported "matches" here.
  it("names Vite when only Vite has drifted", () => {
    const toolchain = readToolchain(checkout({ vue: "3.5.48", vite: "8.4.2", lockVite: "8.4.6" }));

    expect(toolchain.status).toBe("differs");
    expect(toolchainVerdict(toolchain)).toContain("Vite 8.4.2 vs 8.4.6 in the lock");
    expect(toolchainVerdict(toolchain)).not.toContain("Vue");
    expect(toolchainWarning(toolchain)).toContain("Vite 8.4.2 vs 8.4.6 in the lock");
  });

  it("names Vue when only Vue has drifted, and both when both have", () => {
    const vueOnly = readToolchain(checkout({ vue: "3.5.47", vite: "8.4.6", lockVue: "3.5.48" }));
    expect(toolchainVerdict(vueOnly)).toContain("Vue 3.5.47 vs 3.5.48 in the lock");
    expect(toolchainVerdict(vueOnly)).not.toContain("Vite");

    const both = readToolchain(checkout({ vue: "3.5.47", vite: "8.4.2", lockVue: "3.5.48", lockVite: "8.4.6" }));
    expect(toolchainVerdict(both)).toContain("Vue 3.5.47 vs 3.5.48 in the lock");
    expect(toolchainVerdict(both)).toContain("Vite 8.4.2 vs 8.4.6 in the lock");
  });

  it("says it cannot compare when the lockfile has no entry, instead of calling a workspace layout a mismatch", () => {
    const toolchain = readToolchain(checkout({ vue: "3.5.48", vite: "8.4.6", lockVue: null }));

    expect(toolchain.status).toBe("cannot-compare");
    expect(toolchainVerdict(toolchain)).toBe("cannot compare: package-lock.json has no vue entry");
    expect(toolchainWarning(toolchain)).toBeNull();
  });

  it("reports a missing install rather than crashing", () => {
    const root = mkdtempSync(path.join(tmpdir(), "perf-toolchain-empty-"));
    writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ packages: {} }));
    const toolchain = readToolchain(root);

    expect(toolchain.vue).toBe("missing");
    expect(toolchain.status).toBe("cannot-compare");
  });
});
