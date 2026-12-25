import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProject } from "resuxjs/compiler";

// A category action is a compliance decision. A typo in one used to be read as "neither allow nor block nor review nor
// warn": the match was recorded, the reason line printed `[BLOKC] ...`, no violation flag was set, and the verdict
// stayed allowed. The set is fixed, so a value outside it stops the build naming the value and the accepted ones.

async function appWith(halalAI: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-action-"));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), `export default { halalAI: ${halalAI} };\n`, "utf8");
  return root;
}

describe("a category action the build cannot act on", () => {
  it("stops the build, naming the value and the accepted set", async () => {
    const root = await appWith('{ categories: { gambling: "blokc" } }');
    try {
      const error = await buildProject(root).then(() => null, (reason: unknown) => reason as Error);
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toContain('halalAI.categories["gambling"]');
      expect(error?.message).toContain('"blokc"');
      // The accepted set is named, so the fix is in the message rather than in the docs.
      expect(error?.message).toContain('"block", "warn", "review", "allow"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("stops the build on an empty action, which used to be read as \"not set\" and left the verdict at allowed", async () => {
    const root = await appWith('{ categories: { gambling: "" } }');
    try {
      const error = await buildProject(root).then(() => null, (reason: unknown) => reason as Error);
      expect(error?.message).toContain('halalAI.categories["gambling"] ""');
      expect(error?.message).toContain('"block", "warn", "review", "allow"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("stops the build on a numeric action, instead of crashing the rule and blaming the signing secret", async () => {
    const root = await appWith('{ categories: { gambling: 123 } }');
    try {
      const error = await buildProject(root).then(() => null, (reason: unknown) => reason as Error);
      expect(error?.message).toContain('halalAI.categories["gambling"] 123');
      expect(error?.message).not.toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("builds when the action is one of the four", async () => {
    const root = await appWith('{ categories: { gambling: "block" } }');
    try {
      await expect(buildProject(root)).resolves.toBeTruthy();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("builds when the field is absent, so the category keeps its default", async () => {
    const root = await appWith('{ runtimeScanMaxCharacters: 200000 }');
    try {
      await expect(buildProject(root)).resolves.toBeTruthy();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it("stops the build when categories is not an object at all", async () => {
    const root = await appWith('{ categories: ["gambling"] }');
    try {
      await expect(buildProject(root)).rejects.toThrow(/halalAI\.categories" must be an object/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});
