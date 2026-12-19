import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// `resux build` printed "Built N route(s)" immediately after the compiler step, before the Nitro build, the
// build:finished hooks and the two guards that can still refuse the artifact. A failing build therefore opened with a
// completed-build line and then the error, which is worse than saying nothing: the reassurance is the part a person
// reads. This pins the line to the end of the build, and the case below fails at the Nitro step, which is exactly the
// window the old order printed through.

const roots: string[] = [];

beforeEach(() => {
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
});

afterEach(async () => {
  process.exitCode = 0;
  delete process.env.NITRO_PRESET;
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function scaffold(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-build-order-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "build-order", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  return root;
}

describe("resux build does not announce a finished build before it has finished", () => {
  it("prints no completed-build line when the build fails at the Nitro step", async () => {
    const root = await scaffold();
    // A preset Nitro does not have: the compiler build has already written its routes, and the Nitro step is the next
    // one, so this is the failure the old line printed ahead of.
    process.env.NITRO_PRESET = "not-a-real-preset";

    const log: string[] = [];
    const error: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
      log.push(values.map(String).join(" "));
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
      error.push(values.map(String).join(" "));
    });
    try {
      await runResuxCli(["build", root]);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }

    // The run has to have reached the Nitro step, or the assertion below would hold for the wrong reason.
    expect(error.join("\n")).toContain("Nitro");
    expect(process.exitCode).toBe(1);
    expect(log.join("\n")).not.toMatch(/^Built \d+ route\(s\)/m);
  }, 120_000);

  it("says a generated directory was created only after it exists", async () => {
    const root = await scaffold();
    const createdLines: Array<{ line: string; existed: boolean }> = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
      const line = values.map(String).join(" ");
      if (line.includes("Created generated directory:")) {
        const shown = line.slice(line.indexOf("Created generated directory: ") + "Created generated directory: ".length);
        createdLines.push({ line, existed: existsSync(path.join(root, shown.trim())) });
      }
    });
    try {
      await runResuxCli(["build", root, "--debug"]);
    } finally {
      logSpy.mockRestore();
    }

    expect(createdLines.length).toBeGreaterThan(0);
    // The line is a statement about a directory that exists at the moment it is printed, not one the next call creates.
    for (const entry of createdLines) {
      expect(entry.existed, entry.line).toBe(true);
    }
  }, 120_000);
});
