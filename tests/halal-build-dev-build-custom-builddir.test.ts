import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The sequence that made a project unusable: build, then dev refusing to start on the artifact that build had just
// written, then the next build refusing too, until the build directory was deleted by hand. A custom Nitro buildDir is
// neither .output nor the resux build directory, so the source scan walked it and read the prerender bundle the build
// wrote there as if the developer had typed it. One test, one tree, the three commands in order.
const cliEntry = path.resolve(__dirname, "../dist/bin.js");

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-build-dev-build-"));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "build-dev-build", version: "0.0.0", type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><p>home</p></main></template>\n");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
  await writeFile(
    path.join(root, "nitro.config.ts"),
    'export default { buildDir: ".build-out", prerender: { crawlLinks: false, routes: ["/"] } };\n',
  );
  return root;
}

function outputOf(run: { stdout?: string | null; stderr?: string | null }): string {
  return `${run.stdout ?? ""}${run.stderr ?? ""}`;
}

function build(root: string) {
  return spawnSync(process.execPath, [cliEntry, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    env: { ...process.env, NO_COLOR: "1" },
  });
}

/** Runs dev until it has printed something that means it is up, or exits, then stops it. */
async function runDev(root: string): Promise<string> {
  const child = spawn(process.execPath, [cliEntry, "dev"], {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1" },
  });
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  const finished = new Promise<void>((resolve) => {
    child.on("exit", () => resolve());
  });
  const ready = new Promise<void>((resolve) => {
    const startedAt = Date.now();
    const tick = setInterval(() => {
      const up = /(localhost|127\.0\.0\.1|listening|ready)/i.test(output);
      if (up || child.exitCode !== null || Date.now() - startedAt > 60_000) {
        clearInterval(tick);
        resolve();
      }
    }, 100);
  });
  await Promise.race([finished, ready]);
  child.kill("SIGKILL");
  await finished;
  return output;
}

describe("a project with a custom build directory and a prerendered route", () => {
  it("builds, starts dev, and builds again on the same tree", async () => {
    const root = await project();
    try {
      const first = build(root);
      expect(first.status, outputOf(first)).toBe(0);
      expect(existsSync(path.join(root, ".build-out"))).toBe(true);

      const devOutput = await runDev(root);
      expect(devOutput).not.toContain("review_required");
      expect(devOutput).not.toContain("Code builds or runs text the scanner cannot check at build time");

      const second = build(root);
      expect(second.status, outputOf(second)).toBe(0);
      expect(outputOf(second)).not.toContain("review_required");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 420_000);
});
