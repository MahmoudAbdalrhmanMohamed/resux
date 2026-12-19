import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";
import { loadProjectPolicy } from "../src/halal-core/config.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";

// `resux deploy` is the command that writes the files a deployment needs, and the generator was only ever called
// directly by its tests: nothing proved what the command does to a project - which files each preset writes, that an
// existing file is refused by name instead of silently replaced, that --force replaces it, and that a file already
// correct is left alone on a read-only root. The deploy guard refuses to run without a report a build authenticated, so
// each case writes one the way a build does and then drives the command through its argv path.

const SECRET = "0123456789abcdef0123456789abcdef";
const roots: string[] = [];

beforeEach(() => {
  process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
});

afterEach(async () => {
  process.exitCode = 0;
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

function captureConsole(): { log: string[]; error: string[]; restore: () => void } {
  const log: string[] = [];
  const error: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    log.push(values.map(String).join(" "));
  });
  const errorSpy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
    error.push(values.map(String).join(" "));
  });
  return {
    log,
    error,
    restore: () => {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    },
  };
}

/** A project with a report an authenticated build wrote, and no deployment files of its own. */
async function deployableProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-cli-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "deploy-cli", private: true, type: "module", dependencies: { resuxjs: "1.14.1" } }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");

  const outDir = path.join(root, ".resux");
  const policy = await loadProjectPolicy(root);
  generateHalalReport(scanProject(root, { buildDir: ".resux" }), policy, outDir, {
    requireAuthenticated: true,
    signingSecret: SECRET,
  });
  return root;
}

async function deploy(root: string, args: string[] = []): Promise<{ log: string; error: string; code: number }> {
  const output = captureConsole();
  try {
    await runResuxCli(["deploy", root, ...args]);
  } finally {
    output.restore();
  }
  return { log: output.log.join("\n"), error: output.error.join("\n"), code: process.exitCode ?? 0 };
}

describe("resux deploy writes the files its preset names", () => {
  it("writes the node guide by default, and no container files", async () => {
    const root = await deployableProject();
    const result = await deploy(root);

    expect(result.code).toBe(0);
    expect(result.log).toContain("Wrote Resux node deployment file(s):");
    expect(result.log).toContain("DEPLOYMENT.md");
    const guide = await readFile(path.join(root, "DEPLOYMENT.md"), "utf8");
    expect(guide).toContain("## Node Server");
    await expect(stat(path.join(root, "Dockerfile"))).rejects.toThrow();
  }, 60_000);

  it("writes a Dockerfile and a .dockerignore for the docker preset", async () => {
    const root = await deployableProject();
    const result = await deploy(root, ["--preset", "docker"]);

    expect(result.code).toBe(0);
    expect(result.log).toContain("Dockerfile");
    expect(result.log).toContain(".dockerignore");
    expect(await readFile(path.join(root, "Dockerfile"), "utf8")).toContain("FROM node:");
  }, 60_000);

  it("refuses to replace a file it did not write, and names it", async () => {
    const root = await deployableProject();
    await writeFile(path.join(root, "DEPLOYMENT.md"), "# Our deployment notes\n", "utf8");

    const result = await deploy(root, ["--preset", "node"]);

    expect(result.code).toBe(1);
    expect(result.error).toContain("DEPLOYMENT.md already exists. Re-run with --force to overwrite it.");
    expect(await readFile(path.join(root, "DEPLOYMENT.md"), "utf8")).toBe("# Our deployment notes\n");
  }, 60_000);

  it("replaces it with --force", async () => {
    const root = await deployableProject();
    await writeFile(path.join(root, "DEPLOYMENT.md"), "# Our deployment notes\n", "utf8");

    const result = await deploy(root, ["--preset", "node", "--force"]);

    expect(result.code).toBe(0);
    const guide = await readFile(path.join(root, "DEPLOYMENT.md"), "utf8");
    expect(guide).toContain("## Node Server");
    expect(guide).not.toBe("# Our deployment notes\n");
  }, 60_000);

  it("deploys again without --force and leaves the correct file untouched, so a read-only root can still deploy", async () => {
    const root = await deployableProject();
    await deploy(root, ["--preset", "node"]);
    const before = await stat(path.join(root, "DEPLOYMENT.md"));

    // Nothing differs, so nothing is written and no flag is needed: the second run is the one a read-only root makes.
    const result = await deploy(root, ["--preset", "node"]);
    const after = await stat(path.join(root, "DEPLOYMENT.md"));

    expect(result.code).toBe(0);
    expect(result.error).not.toContain("already exists");
    expect(after.mtimeMs).toBe(before.mtimeMs);
    // Nothing was written, so nothing may be reported as written, and the files it found correct are named.
    expect(result.log).not.toContain("Wrote Resux");
    expect(result.log).toContain("Already up to date, nothing written: DEPLOYMENT.md");
  }, 60_000);

  it("still refuses a file that differs, even by one line", async () => {
    const root = await deployableProject();
    await deploy(root, ["--preset", "node"]);
    const guidePath = path.join(root, "DEPLOYMENT.md");
    const generated = await readFile(guidePath, "utf8");
    await writeFile(guidePath, `${generated}\nOur own note.\n`, "utf8");

    const result = await deploy(root, ["--preset", "node"]);

    expect(result.code).toBe(1);
    expect(result.error).toContain("DEPLOYMENT.md already exists. Re-run with --force to overwrite it.");
  }, 60_000);
});

/** The deploy guard ends the process rather than returning, which is what stops a deploy that must not happen. */
async function deployExpectingExit(root: string, args: string[] = []): Promise<{ log: string; error: string; exitCode: number | undefined }> {
  const output = captureConsole();
  let exitCode: number | undefined;
  const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exitCode = code;
    throw new Error(`process.exit(${code ?? ""})`);
  }) as never);
  try {
    await runResuxCli(["deploy", root, ...args]).catch(() => undefined);
  } finally {
    exitSpy.mockRestore();
    output.restore();
  }
  return { log: output.log.join("\n"), error: output.error.join("\n"), exitCode };
}

describe("resux deploy names the reason it refused", () => {
  it("says the deploy guard requires an authenticated report, not that a variable is set", async () => {
    const root = await deployableProject();
    // An unsigned report is what a build without a secret writes, and it is what this process sees when the secret is
    // absent. The old message blamed RESUX_HALAL_REPORT_SIGNING_SECRET for being set when nothing was set at all.
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    const policy = await loadProjectPolicy(root);
    generateHalalReport(scanProject(root, { buildDir: ".resux" }), policy, path.join(root, ".resux"));

    const result = await deployExpectingExit(root, ["--preset", "node"]);

    expect(result.exitCode).toBe(1);
    expect(result.error).toContain("Deployment rejected");
    expect(result.error).toContain("`resux deploy` requires an authenticated report");
    expect(result.error).not.toContain("or RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED is set");
  }, 60_000);
});
