import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { previewNeedsBuild } from "../src/cli.js";
import { formatAiDeliveryReport, scanAiDelivery } from "../src/geo/delivery.js";

// A message that carries a resolved path is a message whose bytes differ by machine and by platform: the same build
// prints `C:\Users\runner\AppData\...` on Windows and `/home/runner/...` on Linux, and the tests that pin those words
// pass on one and fail on the other. What a person reads names the thing inside their project; a machine that needs
// the absolute path reads the JSON. These cases fail if a path leaks back into a sentence.

const bin = path.resolve("dist", "bin.js");
const repoRoot = path.resolve(".");
const roots: string[] = [];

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

/** A one-page app that resolves resuxjs to this checkout, the way an installed package would. */
async function tinyApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-paths-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "paths", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Text</main></template>\n");
  return root;
}

/**
 * The symlinked-framework warning names the resolved framework path on purpose - the same class as the [resux:debug]
 * line - and only appears where the framework resolves outside node_modules, which is how CI checks out. It is exempt
 * from the no-backslash rule, narrowly: only lines carrying that warning's own words are dropped, so the rest of the
 * output is still held to it.
 */
function withoutResolvedFrameworkPath(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.includes("which is outside a node_modules directory"))
    .join("\n");
}

describe("a message names the project's own path", () => {
  it("the delivery report names the build directory inside the project", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-paths-report-"));
    roots.push(root);
    const said = formatAiDeliveryReport(await scanAiDelivery(path.join(root, ".output", "public"), root));
    expect(said).toContain("No build output at .output/public");
    expect(said, "no absolute path in the sentence").not.toContain(root);
    expect(said, "no backslash in the sentence").not.toContain("\\");
  });

  it("preview names the artifact it is missing, not where the machine keeps it", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-paths-preview-"));
    roots.push(root);
    const outDir = path.join(root, ".output");
    await mkdir(path.join(outDir, "server"), { recursive: true });
    await writeFile(path.join(outDir, "server", "manifest.mjs"), "export default {};");
    const lines: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => String(arg)).join(" "));
    });
    try {
      expect(await previewNeedsBuild(outDir, { vite: "build", server: "bundle" }, root)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    const said = lines.join("\n");
    expect(said).toContain(".output has no manifest.json");
    expect(said, "no absolute path in the warning").not.toContain(root);
    expect(said, "no backslash in the warning").not.toContain("\\");
  });

  it("check prints no absolute path and no backslash", async () => {
    const root = await tinyApp();
    const { stdout, stderr } = runCli(["check", "--ai-delivery"], root);
    const said = `${stdout}\n${stderr}`;
    expect(said, "check said nothing about the delivery report").toContain("AI delivery");
    expect(said, "check printed the project's absolute path").not.toContain(root);
    expect(said, "check printed this checkout's absolute path").not.toContain(repoRoot);
    expect(said, "check printed a Windows separator").not.toContain("\\");
  });

  it("build prints no absolute path and no backslash", async () => {
    const root = await tinyApp();
    const { status, stdout, stderr } = runCli(["build"], root);
    const said = `${stdout}\n${stderr}`;
    expect(status, said.slice(-600)).toBe(0);
    // The completion line is the one this patch changed: it names the build directory inside the project.
    expect(said).toContain("route(s) into .resux");
    expect(said, "build printed the project's absolute path").not.toContain(root);
    expect(withoutResolvedFrameworkPath(said), "build printed a Windows separator").not.toContain("\\");
  }, 180_000);

  it("the inspect listings name files inside the project", async () => {
    const root = await tinyApp();
    const built = runCli(["build"], root);
    expect(built.status, built.stderr.slice(-400)).toBe(0);
    const { stdout, stderr } = runCli(["inspect"], root);
    const said = `${stdout}\n${stderr}`;
    // The routes listing prints "  <route> -> <file>", which is one of the three listings this patch routed through
    // toAppRelativePath. A raw path.relative() there is a backslash path on Windows, so the assertion is the class.
    expect(said).toContain("Routes");
    expect(said).toContain("pages/index.vue");
    expect(said, "inspect printed the project's absolute path").not.toContain(root);
    expect(withoutResolvedFrameworkPath(said), "inspect printed a Windows separator").not.toContain("\\");
  }, 240_000);

  it("inspect prints no absolute path and no backslash", async () => {
    const root = await tinyApp();
    const { stdout, stderr } = runCli(["inspect"], root);
    const said = `${stdout}\n${stderr}`;
    expect(said).toContain("Resux app: .");
    expect(said).toContain("Build dir: ");
    expect(said, "inspect printed the project's absolute path").not.toContain(root);
    expect(said, "inspect printed a Windows separator").not.toContain("\\");
  });
});
