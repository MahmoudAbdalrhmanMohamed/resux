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
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-dyn-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}
const evaluate = (root: string) => evaluateRules(scanProject(root) as never, { projectType: "general" } as never);

describe("Halal Core dynamic construct review", () => {
  it("flags eval, new Function and a data URL import as review required", async () => {
    const root = await project({
      "pages/index.vue": "<template><p>ok</p></template>",
      "utils/a.ts": 'export const run = (s: string) => eval(s);',
      "utils/b.ts": 'export const fn = new Function("x", "return x");',
      "utils/c.ts": 'export const m = await import("data:text/javascript,export default 1");',
    });
    const result = evaluate(root);
    expect(result.status).toBe("review_required");
    expect(result.reasons.join("\n")).toMatch(/eval\(\.\.\.\)/);
    expect(result.reasons.join("\n")).toMatch(/new Function\(\.\.\.\)/);
    expect(result.reasons.join("\n")).toMatch(/import\("data:\.\.\."\)/);
  });

  it("flags decoders on values that only exist at run time", async () => {
    const root = await project({
      "utils/a.ts": "export const decode = (input: string) => atob(input);",
      "utils/b.ts": "export const build = (codes: number[]) => String.fromCharCode(...codes);",
      "utils/c.ts": "export const parse = (raw: string) => Buffer.from(raw, \"base64\").toString();",
    });
    const result = evaluate(root);
    expect(result.status).toBe("review_required");
    expect(result.reasons.join("\n")).toMatch(/atob\(\)/);
    expect(result.reasons.join("\n")).toMatch(/String\.fromCharCode\(\)/);
    expect(result.reasons.join("\n")).toMatch(/Buffer\.from\(\)/);
  });

  it("does not flag decoders on foldable literals, which are decoded and scanned instead", async () => {
    const root = await project({
      "utils/a.ts": 'const safe = atob("aGVsbG8="); export const s = safe;',
      "utils/b.ts": 'const code = "aGVsbG8="; export const t = atob(code);',
      "utils/c.ts": "export const c = String.fromCharCode(104, 105);",
      "pages/index.vue": "<template><p>ok</p></template>",
    });
    const result = evaluate(root);
    expect(result.status).not.toBe("review_required");
    expect(result.reasons.join("\n")).not.toMatch(/scanner cannot check/);
  });

  it("flags constructs inside a .vue script block", async () => {
    const root = await project({
      "pages/index.vue": '<script setup lang="ts">const go = (s: string) => eval(s);</script><template><p>ok</p></template>',
    });
    const result = evaluate(root);
    expect(result.status).toBe("review_required");
  });

  it("does not flag ordinary code", async () => {
    const root = await project({
      "pages/index.vue": "<template><p>ok</p></template>",
      "utils/a.ts": 'export const greet = (name: string) => `hi ${name}`;',
      "utils/b.ts": 'export const load = () => import("./other");',
    });
    const result = evaluate(root);
    expect(result.status).not.toBe("review_required");
    expect(result.reasons.join("\n")).not.toMatch(/scanner cannot check/);
  });

  it("respects a category override that allows dynamic code", async () => {
    const root = await project({ "utils/a.ts": "export const run = (s: string) => eval(s);" });
    const result = evaluateRules(scanProject(root) as never, {
      projectType: "general",
      halalAI: { categories: { dynamicCode: "allow" } },
    } as never);
    expect(result.reasons.join("\n")).not.toMatch(/scanner cannot check/);
  });

  it("respects the scanDynamicCode toggle", async () => {
    const root = await project({ "utils/a.ts": "export const run = (s: string) => eval(s);" });
    const result = evaluateRules(scanProject(root) as never, {
      projectType: "general",
      halalAI: { scanDynamicCode: false },
    } as never);
    expect(result.reasons.join("\n")).not.toMatch(/scanner cannot check/);
  });
});
