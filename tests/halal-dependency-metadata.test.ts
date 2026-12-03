import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-depmeta-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}
const depPkg = (description: string, keywords: string[] = []) =>
  JSON.stringify({ name: "x", version: "1.0.0", description, keywords });

describe("Halal Core dependency metadata", () => {
  it("blocks a dependency whose description matches a keyword rule", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "odds-kit": "1.0.0" } }),
      "node_modules/odds-kit/package.json": depPkg("Calculate odds for your online casino and sportsbook"),
      "pages/index.vue": "<template><p>ok</p></template>",
    });
    const result = evaluateRules(scanProject(root) as never, { projectType: "general" } as never);
    expect(result.status).toBe("blocked");
    expect(result.reasons.join("\n")).toMatch(/Dependency odds-kit metadata matches gambling pattern/);
  });

  it("checks keywords, not only the description", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "fast-text": "1.0.0" } }),
      "node_modules/fast-text/package.json": depPkg("Text utilities", ["string", "betting"]),
    });
    const result = evaluateRules(scanProject(root) as never, { projectType: "general" } as never);
    expect(result.status).toBe("blocked");
    expect(result.reasons.join("\n")).toMatch(/dependency:fast-text|Dependency fast-text/);
  });

  it("reads scoped packages", async () => {
    const root = await project({
      "package.json": JSON.stringify({ dependencies: { "@bet/tracker": "1.0.0" } }),
      "node_modules/@bet/tracker/package.json": depPkg("Track sports betting slips"),
    });
    const result = evaluateRules(scanProject(root) as never, { projectType: "general" } as never);
    expect(result.status).toBe("blocked");
    expect(result.reasons.join("\n")).toMatch(/Dependency @bet\/tracker metadata/);
  });

  it("ignores clean dependencies and ones that are not installed", async () => {
    const root = await project({
      "package.json": JSON.stringify({
        dependencies: { "fast-text": "1.0.0", "not-installed": "1.0.0" },
        devDependencies: { "dev-only": "1.0.0" },
      }),
      "node_modules/fast-text/package.json": depPkg("Fast text utilities", ["string", "unicode"]),
      "node_modules/dev-only/package.json": depPkg("A lint helper"),
      "pages/index.vue": "<template><p>ok</p></template>",
    });
    const result = evaluateRules(scanProject(root) as never, { projectType: "general" } as never);
    expect(result.status).not.toBe("blocked");
    expect(result.reasons.join("\n")).not.toMatch(/metadata matches/);
  });
});
