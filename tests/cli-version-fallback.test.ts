import { afterEach, describe, expect, it, vi } from "vitest";

// getResuxVersion() reads the package.json beside the CLI. When that read fails it used to fall back to the literal
// "1.8.7", a version the package had not been for seven minor releases, so `resux --version` could report a number
// nobody could trust. The fallback is now "unknown".
vi.mock("node:module", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:module")>();
  return {
    ...actual,
    createRequire: () => {
      throw new Error("package.json is not readable");
    },
  };
});

describe("resux --version when the package metadata cannot be read", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("prints unknown instead of a stale version number", async () => {
    vi.resetModules();
    const { runResuxCli } = await import("../src/cli.js");
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
      logs.push(values.map(String).join(" "));
    });

    await runResuxCli(["--version"]);

    expect(logs.join("\n")).toBe("unknown");
  });
});
