import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCreateResux } from "../src/create.js";

// docs/reference/cli.md documents `--package-manager <pm>` and `--pm <pm>` as selecting npm, pnpm, yarn or bun "for
// generated instructions". Nothing asserted that the flag reaches them: the only test naming it checks that the
// scaffolder's README lists the flag. These scaffold with each form and read the instructions a user is given, so the
// assertion is about the printed next steps rather than about the parser.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function scaffold(args: string[]): Promise<{ output: string; target: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-package-manager-"));
  roots.push(root);
  const target = path.join(root, "app");
  const lines: string[] = [];
  const original = console.log;
  console.log = (...parts: unknown[]) => {
    lines.push(parts.join(" "));
  };
  try {
    await runCreateResux([target, "--template", "minimal", "--no-install", ...args]);
  } finally {
    console.log = original;
  }
  return { output: lines.join("\n"), target };
}

describe("resux init selects the package manager named by the flag", () => {
  it("writes the next steps for pnpm when --pm says pnpm", async () => {
    const { output } = await scaffold(["--pm", "pnpm"]);
    expect(output).toContain("pnpm install");
    expect(output).toContain("pnpm dev");
    expect(output).not.toMatch(/(^|\s)npm install/);
  });

  it("accepts the long form with an equals sign", async () => {
    const { output } = await scaffold(["--package-manager=pnpm"]);
    expect(output).toContain("pnpm install");
    expect(output).toContain("pnpm dev");
  });

  it("uses the run subcommand bun needs", async () => {
    const { output } = await scaffold(["--pm", "bun"]);
    expect(output).toContain("bun install");
    expect(output).toContain("bun run dev");
  });

  it("refuses a package manager it does not support, and scaffolds nothing", async () => {
    await expect(scaffold(["--pm", "cargo"])).rejects.toThrow(
      "Package manager must be one of npm, pnpm, yarn, or bun.",
    );
    expect(existsSync(path.join(roots[0], "app"))).toBe(false);
  });
});
