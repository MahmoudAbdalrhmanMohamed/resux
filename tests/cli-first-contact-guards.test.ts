import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertFrameworkInstalled, deploymentSecretWarnings, ResuxCliError } from "../src/cli.ts";
import type { resolveDeployment } from "../src/deploy/index.ts";

type DeploymentResolution = Awaited<ReturnType<typeof resolveDeployment>>;

// Two first-contact guards that a green CI does not otherwise touch, because every fixture in this suite happens to
// avoid them: the project that declares resuxjs but has not installed it (a fresh clone before npm install, a broken
// install - the state the original reproduction ended in), and the deploy target that cannot be resolved while `check`
// is warning about the signing secret. Both are the sort of thing a stranger meets and we do not.

const repoRoot = path.resolve(import.meta.dirname, "..");
const temps: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const dir of temps.splice(0, temps.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function createProject(prefix: string, manifest: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  temps.push(root);
  await writeFile(path.join(root, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return root;
}

const declares = { name: "declares-resuxjs", private: true, dependencies: { resuxjs: "^1.14.0" } };
const doesNotDeclare = { name: "no-resuxjs", private: true };

describe("a project that declares resuxjs but cannot resolve it", () => {
  it("is named with the command that installs it, instead of a resolver traceback", async () => {
    // No node_modules anywhere under the temporary directory, and the framework is not installed into it: exactly the
    // state of a fresh clone before `npm install`, which is where the original reproduction ended.
    const root = await createProject("resux-guard-uninstalled", declares);

    await expect(assertFrameworkInstalled(root)).rejects.toBeInstanceOf(ResuxCliError);
    await expect(assertFrameworkInstalled(root)).rejects.toThrow(/cannot be found from there/);
    await expect(assertFrameworkInstalled(root)).rejects.toMatchObject({
      hint: expect.stringContaining("npm install"),
    });
  }, 30000);

  it("is let through once resuxjs resolves, as a hoisted workspace install does", async () => {
    const root = await createProject("resux-guard-installed", declares);
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "junction");

    await expect(assertFrameworkInstalled(root)).resolves.toBeUndefined();
  }, 30000);

  it("is let through when the install's exports hides ./package.json", async () => {
    // An install whose "exports" lists subpaths and nothing else has no "resuxjs/package.json" to resolve, and the guard
    // read that as not installed - so every writing command refused a project that had done nothing wrong. The package
    // is installed; only the way it was asked was wrong.
    const root = await createProject("resux-guard-hidden-exports", declares);
    const installed = path.join(root, "node_modules", "resuxjs");
    await mkdir(installed, { recursive: true });
    await writeFile(
      path.join(installed, "package.json"),
      JSON.stringify({ name: "resuxjs", version: "1.14.0", type: "module", exports: { "./runtime": "./dist/runtime/index.js" } }),
      "utf8",
    );

    await expect(assertFrameworkInstalled(root)).resolves.toBeUndefined();
  }, 30000);

  it("does not check a project that never declared resuxjs, which the project rule already refused or accepted", async () => {
    const root = await createProject("resux-guard-undeclared", doesNotDeclare);

    await expect(assertFrameworkInstalled(root)).resolves.toBeUndefined();
  }, 30000);
});

describe("the deployment signing secret warning in check", () => {
  const production = {
    target: "vercel",
    nitroPreset: "vercel",
    outputLabel: ".vercel/output",
    reason: "environment provider (vercel)",
    isProductionDeployment: true,
  } as DeploymentResolution;

  const local = {
    target: "node",
    nitroPreset: "node-server",
    outputLabel: ".output",
    reason: "default node target",
    isProductionDeployment: false,
  } as DeploymentResolution;

  const resolveTo = (resolution: DeploymentResolution) => async () => resolution;

  it("warns that the build needs the secret and that start needs the same value", async () => {
    const root = await createProject("resux-guard-secret-missing", declares);
    const warnings = await deploymentSecretWarnings(root, path.join(root, ".resux"), {}, resolveTo(production));

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("deploys to vercel");
    expect(warnings[0]).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(warnings[0]).toContain("when it starts");
  }, 30000);

  it("names the length rule when the secret is too short, and never prints its value", async () => {
    const root = await createProject("resux-guard-secret-short", declares);
    const secret = "too-short-to-sign";
    const warnings = await deploymentSecretWarnings(
      root,
      path.join(root, ".resux"),
      { RESUX_HALAL_REPORT_SIGNING_SECRET: secret },
      resolveTo(production),
    );

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("at least 32");
    expect(warnings[0]).not.toContain(secret);
  }, 30000);

  it("is quiet when the secret is set, when the target is local, and on a CI run", async () => {
    const root = await createProject("resux-guard-secret-quiet", declares);
    const outDir = path.join(root, ".resux");
    const secret = "a-deployment-secret-of-at-least-32-characters";

    await expect(
      deploymentSecretWarnings(root, outDir, { RESUX_HALAL_REPORT_SIGNING_SECRET: secret }, resolveTo(production)),
    ).resolves.toEqual([]);
    await expect(deploymentSecretWarnings(root, outDir, {}, resolveTo(local))).resolves.toEqual([]);
    await expect(
      deploymentSecretWarnings(root, outDir, { CI: "true" }, resolveTo(production)),
    ).resolves.toEqual([]);
  }, 30000);

  it("warns instead of crashing when the deploy target cannot be resolved, and prints no secret", async () => {
    const root = await createProject("resux-guard-secret-unresolvable", declares);
    const secret = "a-deployment-secret-of-at-least-32-characters";
    const warnings = await deploymentSecretWarnings(
      root,
      path.join(root, ".resux"),
      { RESUX_HALAL_REPORT_SIGNING_SECRET: secret },
      async () => {
        throw new Error("deploy config is unreadable");
      },
    );

    // The failure is reported as a warning, not thrown: `check` keeps answering, and says it could not answer this.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Could not resolve this project's deploy target");
    expect(warnings[0]).toContain("deploy config is unreadable");
    expect(warnings[0]).not.toContain(secret);
  }, 30000);
});
