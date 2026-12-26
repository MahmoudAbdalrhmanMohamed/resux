import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeDeployTarget, resolveResuxDeployConfig } from "../src/deploy/common.js";

// `deploy.target` names where the build goes. It was read twice - once out of the config module, once out of the source
// text - and both readers returned null for a string outside their list, which every caller read as "the project named
// no target". So `deploy.target: "vercel2"` built, deployed wherever auto-detection decided, and the project's own
// setting did nothing: the one value in this class where the silence sends the build somewhere the person did not
// choose.
//
// Three rows: an accepted target is read, an unknown one stops naming the field, the value and the six targets, and an
// absent one leaves the target unset.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function project(sourceBody?: string): Promise<{ appRoot: string; outDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-target-"));
  roots.push(root);
  const appRoot = path.join(root, "app");
  const outDir = path.join(appRoot, ".resux");
  await mkdir(outDir, { recursive: true });
  if (sourceBody !== undefined) {
    await writeFile(path.join(appRoot, "resux.config.ts"), sourceBody);
  }
  return { appRoot, outDir };
}

const sourceWithTarget = (target: string) =>
  `export default defineResuxConfig({\n  deploy: {\n    target: "${target}"\n  }\n})\n`;

async function errorOf(target: string): Promise<string> {
  const { appRoot, outDir } = await project(sourceWithTarget(target));
  try {
    await resolveResuxDeployConfig(appRoot, outDir);
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

describe("deploy.target", () => {
  it("accepted: the target the project named is the target that is read", async () => {
    const { appRoot, outDir } = await project(sourceWithTarget("vercel"));
    expect((await resolveResuxDeployConfig(appRoot, outDir)).config.target).toBe("vercel");
  });

  it("accepted: a target written in another case is still that target", () => {
    expect(normalizeDeployTarget(" Vercel ")).toBe("vercel");
  });

  it("unknown: stops, naming the field, the value and the six targets", async () => {
    const message = await errorOf("vercel2");
    expect(message).toContain('deploy.target "vercel2"');
    expect(message).toContain('"auto", "node", "vercel", "netlify", "cloudflare", "static"');
  });

  it("unknown: an empty string is not \"no target\" either", async () => {
    expect(await errorOf("")).toContain("deploy.target");
  });

  it("absent: no deploy block leaves the target unset and does not throw", async () => {
    const { appRoot, outDir } = await project(`export default defineResuxConfig({ halalAI: {} })\n`);
    const resolved = await resolveResuxDeployConfig(appRoot, outDir);
    expect(resolved.config.target).toBeUndefined();
    expect(resolved.from).toBe("none");
  });

  it("absent: normalizeDeployTarget keeps returning null for an unset value", () => {
    expect(normalizeDeployTarget(undefined)).toBeNull();
    expect(normalizeDeployTarget(null)).toBeNull();
  });
});
