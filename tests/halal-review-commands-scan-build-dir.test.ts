import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveDevHalalOverlay, runResuxCli } from "../src/cli.ts";
import { runHalalExplain } from "../src/halal-core/cli/explain.js";
import { runHalalSubmitReview } from "../src/halal-core/cli/submitReview.js";
import { runHalalVerifyReview } from "../src/halal-core/cli/verifyReview.js";

// The halal commands answered the same question about the same project in opposite directions. `check` and the build
// guard leave the project's configured build directory out of the scan, because the framework wrote everything in it;
// `explain`, `submit-review` and `verify-review` scanned the whole tree. A project that builds into a directory other
// than `.resux` therefore came out allowed from `check` and blocked from `explain` - on its own generated output - and
// `verify-review` refused an approval that `check` would honour. One project, one tree, one verdict.

const roots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

/**
 * A project that builds into `out-build`, with a gambling term in a file the framework wrote there. The file is the
 * build's output, not something the developer wrote, so no halal command should read it as project content.
 */
async function projectWithGeneratedOutput(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-scan-scope-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "out-build"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "scan-scope", private: true, type: "module", dependencies: { resuxjs: "1.14.1" } }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(
    path.join(root, "resux.config.ts"),
    "export default defineResuxConfig({ buildDir: \"out-build\" });\n",
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  // What the framework emitted, in the project's own build directory.
  await writeFile(path.join(root, "out-build", "chunk.js"), "export const offer = \"casino night\";\n", "utf8");
  return root;
}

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

describe("the halal commands scan the tree the build guard scans", () => {
  it("check leaves the configured build directory out, which is the baseline the other commands must match", async () => {
    const root = await projectWithGeneratedOutput();
    const output = captureConsole();
    try {
      await runResuxCli(["halal", "check", root]);
    } finally {
      output.restore();
    }

    expect(output.log.join("\n")).toContain("Status: allowed");
    expect(process.exitCode ?? 0).toBe(0);
  });

  it("explain gives the same verdict as check, not a block on generated output", async () => {
    const root = await projectWithGeneratedOutput();
    const output = captureConsole();
    try {
      await runResuxCli(["halal", "explain", root]);
    } finally {
      output.restore();
    }

    const printed = output.log.join("\n");
    expect(printed).toContain("Final Decision: \x1b[1mALLOWED");
    expect(printed).not.toContain("out-build/chunk.js");
  }, 60_000);

  it("explain called without an output directory still reads the project's configured build directory", async () => {
    // The exported function is what a project's own script or a test calls; the build directory is the project's
    // declaration, not something the caller has to repeat.
    const root = await projectWithGeneratedOutput();
    const output = captureConsole();
    try {
      await runHalalExplain(root);
    } finally {
      output.restore();
    }

    expect(output.log.join("\n")).toContain("Final Decision: \x1b[1mALLOWED");
  });

  it("verify-review accepts the project check calls allowed", async () => {
    const root = await projectWithGeneratedOutput();
    const output = captureConsole();
    try {
      await expect(runHalalVerifyReview(root)).resolves.toBe(true);
    } finally {
      output.restore();
    }

    expect(output.error.join("\n")).not.toContain("cannot override clearly blocked projects");
  });

  it("the dev overlay is not raised by the project's own build output", async () => {
    const root = await projectWithGeneratedOutput();
    await expect(resolveDevHalalOverlay(root, path.join(root, "out-build"))).resolves.toBeNull();
  });

  it("the dev overlay is still raised by a term in the project's own sources", async () => {
    const root = await projectWithGeneratedOutput();
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>casino night</main></template>\n", "utf8");

    const overlay = await resolveDevHalalOverlay(root, path.join(root, "out-build"));
    expect(overlay).not.toBeNull();
    expect(overlay).toContain("Resux Core Safety Block");
    expect(overlay).toContain("casino");
  });

  it("submit-review sends a reviewer the project's own sources, not its build output", async () => {
    const root = await projectWithGeneratedOutput();
    const output = captureConsole();
    try {
      const requestPath = await runHalalSubmitReview(root, path.join(root, "out-build"));
      output.restore();
      const request = JSON.parse(await readFile(requestPath, "utf8")) as { projectSummary?: { files?: Array<{ file: string }> } };
      expect(request.projectSummary?.files?.map((file) => file.file) ?? []).not.toContain("out-build/chunk.js");
    } finally {
      output.restore();
    }
  });
});
