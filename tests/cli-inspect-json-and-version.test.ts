import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// Two flags a project reaches in its first hour had no test: `--json` on inspect, and the version switches. Both were
// listed in `resux --help`, and nothing failed if the flag stopped changing the output or the version drifted from the
// package's own.

const roots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-cli-flags-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "flags", private: true, type: "module", dependencies: { resuxjs: "1.14.1" } }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  return root;
}

async function run(args: string[]): Promise<{ log: string; error: string }> {
  const log: string[] = [];
  const error: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    log.push(values.map(String).join(" "));
  });
  const errorSpy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
    error.push(values.map(String).join(" "));
  });
  try {
    await runResuxCli(args);
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
  return { log: log.join("\n"), error: error.join("\n") };
}

describe("resux inspect --json", () => {
  it("prints one JSON object a script can parse, and prints text without the flag", async () => {
    const root = await project();

    const json = await run(["inspect", root, "--json"]);
    const parsed = JSON.parse(json.log) as { appRoot?: string; counts?: { routes?: number }; routes?: unknown[] };
    expect(parsed.appRoot).toBe(root);
    expect(parsed.counts?.routes).toBe(1);
    expect(Array.isArray(parsed.routes)).toBe(true);

    const text = await run(["inspect", root]);
    expect(() => JSON.parse(text.log)).toThrow();
    expect(text.log).toContain("Route");
  }, 60_000);
});

describe("the version switches", () => {
  it("prints the version the package itself carries, for --version, -v and the version command", async () => {
    const expected = (JSON.parse(await readFile(path.join(process.cwd(), "package.json"), "utf8")) as { version: string }).version;

    for (const args of [["--version"], ["-v"], ["version"]]) {
      const result = await run(args);
      expect(result.log.trim(), `${args.join(" ")} prints the package version`).toBe(expected);
    }
  });
});
