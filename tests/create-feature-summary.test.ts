import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCreateResux } from "../src/create.js";

// Two things a stranger met on 1.12.1 and could not explain: the scaffold printed "Selected optional features: seo"
// after being asked for a list that did not include seo, and `--features` was silently dropped on the minimal template
// while the same summary still named it. Both are the same defect - the output described a project the tool had not
// built - so both are pinned here.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function scaffold(args: string[]): Promise<string[]> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-create-summary-"));
  roots.push(tempRoot);
  const cwd = process.cwd();
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "));
  });
  process.chdir(tempRoot);
  try {
    await runCreateResux([...args, "--yes", "--no-install"]);
  } finally {
    process.chdir(cwd);
    log.mockRestore();
  }
  return lines;
}

function appRoot(lines: string[]): string {
  const created = lines.find((line) => line.includes("Created Resux app in "));
  expect(created).toBeTruthy();
  return created!.slice(created!.indexOf("Created Resux app in ") + "Created Resux app in ".length).trim();
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

describe("the creator's next-steps summary", () => {
  it("says which features came from the template and which came from --features", async () => {
    const lines = await scaffold(["demo-features", "--template", "default", "--features", "i18n"]);
    const summary = lines.join("\n");

    expect(summary).toContain("Optional features: seo, i18n");
    expect(summary).toContain("included by the default template: seo");
    expect(summary).toContain("added with --features: i18n");
    expect(summary).not.toContain("Selected optional features");
  });

  it("prints one line and no breakdown when the template's own features are the whole answer", async () => {
    const lines = await scaffold(["demo-default"]);
    const summary = lines.join("\n");

    expect(summary).toContain("Optional features: seo");
    expect(summary).not.toContain("included by the");
    expect(summary).not.toContain("added with --features");
  });

  it("writes a feature that was asked for on the minimal template instead of only naming it", async () => {
    const lines = await scaffold(["demo-minimal", "--template", "minimal", "--features", "tests,server-api,tailwind"]);
    const root = appRoot(lines);

    expect(lines.join("\n")).toContain("Optional features: tests, server-api, tailwind");
    expect(await exists(path.join(root, "tests", "basic.test.ts"))).toBe(true);
    expect(await exists(path.join(root, "server", "api", "hello.get.ts"))).toBe(true);
    expect(await exists(path.join(root, "server", "routes", "health.get.ts"))).toBe(true);
    expect(await exists(path.join(root, "server", "plugins", "example.ts"))).toBe(true);
    expect(await exists(path.join(root, "tailwind.config.ts"))).toBe(true);
    expect(await exists(path.join(root, "postcss.config.cjs"))).toBe(true);
    expect(await exists(path.join(root, "assets", "css", "tailwind.css"))).toBe(true);

    const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(packageJson.scripts.test).toBe("vitest run");
    expect(packageJson.devDependencies.vitest).toBeTruthy();
  });
});
