import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// `check --ai-delivery` reads the rendered HTML a build leaves, and that HTML is Nitro's output: <appRoot>/.output/public.
// Resux's `buildDir` is the compiler's output - `.resux` by default, whatever `buildDir` names when it is set - and it
// holds no rendered pages. These cases pin the difference, because pointing the check at buildDir looks like a fix and
// is not one: it would scan a directory with no HTML and report "renders per request" for every project, including one
// that had just prerendered a static site.

const bin = path.resolve("dist", "bin.js");
const repoRoot = path.resolve(".");
const roots: string[] = [];

beforeAll(() => {
  const exists = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
  if (exists.status !== 0) {
    throw new Error(`dist/bin.js did not run: ${exists.stderr ?? ""}${exists.stdout ?? ""}`);
  }
});

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function runCli(args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, NO_COLOR: "1" },
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** A one-page app that resolves resuxjs to this checkout and builds into a buildDir of its own. */
async function appWithCustomBuildDir(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-ai-delivery-output-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "ai-delivery", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Text</main></template>\n");
  await writeFile(path.join(root, "resux.config.ts"), 'export default { buildDir: "dist" };\n');
  return root;
}

describe("check --ai-delivery reads Nitro's output, not buildDir", () => {
  it("reports the pages in .output/public when buildDir names another directory", async () => {
    const root = await appWithCustomBuildDir();
    await mkdir(path.join(root, ".output", "public"), { recursive: true });
    await writeFile(path.join(root, ".output", "public", "index.html"), "<main>Prerendered by Nitro</main>");
    // A page in the compiler's directory, under a route Nitro never wrote: if the check reads buildDir, this is the
    // route it reports, so the assertion below tells the two directories apart rather than just finding some HTML.
    await mkdir(path.join(root, "dist", "public"), { recursive: true });
    await writeFile(path.join(root, "dist", "public", "from-build-dir.html"), "<main>Not a route</main>");

    const { stdout } = runCli(["check", "--ai-delivery", "--json"], root);
    const payload = JSON.parse(stdout.slice(stdout.indexOf("{"))) as {
      aiDelivery?: { rows?: Array<{ route?: string }> };
    };
    const routes = (payload.aiDelivery?.rows ?? []).map((row) => row.route);
    expect(routes, "the report lists the route Nitro rendered").toContain("/");
    expect(routes, "the report does not list the compiler's directory").not.toContain("/from-build-dir");
    expect(routes, "the report lists exactly the page Nitro wrote").toHaveLength(1);
  });

  it("says there is no build-time HTML when only buildDir has HTML", async () => {
    const root = await appWithCustomBuildDir();
    await mkdir(path.join(root, "dist", "public"), { recursive: true });
    await writeFile(path.join(root, "dist", "public", "index.html"), "<main>Only in buildDir</main>");

    const { stdout, stderr } = runCli(["check", "--ai-delivery"], root);
    const said = `${stdout}\n${stderr}`;
    expect(said, "the check still looks at .output/public").toContain("renders per request");
    expect(said, "the check did not read the compiler's directory").not.toContain("all carry text");
  });
});
