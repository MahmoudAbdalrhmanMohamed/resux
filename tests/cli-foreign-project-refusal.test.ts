import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertResuxProject, runResuxCli } from "../src/cli.ts";

// A stranger with a folder of files and the CLI in hand: `npx resuxjs build` used to write a whole scaffold into that
// folder - .gitignore, .npmrc, app.vue, assets, the generated Nitro files - and then die inside Nitro's resolver,
// because the nitro.config.ts it had just written imports resuxjs and resuxjs is not installed there. Every command
// that writes now refuses a directory that is not a Resux project, before the first byte lands, and names what is
// missing.

const repoRoot = path.resolve(import.meta.dirname, "..");

const temps: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const dir of temps.splice(0, temps.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function captureStderr(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

function stackFrames(text: string): string[] {
  return text.split("\n").filter((line) => /^\s+at /.test(line));
}

/** A directory that looks like an app to a person and like nothing to the CLI: a package.json and one page. */
async function createForeignDirectory(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  temps.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "foreign", private: true }, null, 2)}\n`,
    "utf8",
  );
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  return root;
}

describe("a directory whose own package.json names itself resuxjs", () => {
  it("is a Resux project, because a package resolving its own name is not an install", async () => {
    // Node's self-reference: a manifest that names itself resolves that name through its own "exports", which is how the
    // CLI answers the question when it runs inside the framework's own checkout. The resolver reaches the same answer
    // through its entry step and the directory walk, so this pins the behaviour rather than a branch in the marker: a
    // writing command must not refuse the framework's own repository as "not a Resux project".
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-self-named-"));
    temps.push(root);
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "resuxjs", version: "0.0.0", private: true, exports: { "./package.json": "./package.json" } }, null, 2)}\n`,
      "utf8",
    );

    // No node_modules, no config file and no build output: the self-reference is the only marker that answers.
    await expect(assertResuxProject("build", root)).resolves.toBeUndefined();
  }, 30000);
});

describe("a writing command in a directory that is not a Resux project", () => {
  it("refuses to build, names what is missing, and writes nothing", async () => {
    const root = await createForeignDirectory("resux-foreign-build");
    const before = (await readdir(root)).sort();

    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["build", root])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    const printed = stderr.lines.join("\n");
    expect(process.exitCode).toBe(1);
    expect(printed).toContain("is not one");
    expect(printed).toContain('package.json does not list "resuxjs"');
    expect(printed).toContain("resux.config.ts");
    expect(printed).toContain("Nothing was written.");
    // The sentence is the whole message: a stranger gets no resolver traceback for a directory that is simply not a
    // Resux app.
    expect(stackFrames(printed)).toEqual([]);

    // The assertion that matters: the directory is exactly as it was. No .gitignore, .npmrc, .env.example, app.vue,
    // assets, public, types, .resux, .nitro or .resux-nitro.
    expect((await readdir(root)).sort()).toEqual(before);
  }, 60000);

  it("refuses prepare the same way", async () => {
    const root = await createForeignDirectory("resux-foreign-prepare");
    const before = (await readdir(root)).sort();

    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["prepare", root])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    expect(process.exitCode).toBe(1);
    expect(stderr.lines.join("\n")).toContain("Nothing was written.");
    expect((await readdir(root)).sort()).toEqual(before);
  }, 60000);

  it("refuses check --fix, which is the command the refusal points a reader at", async () => {
    const root = await createForeignDirectory("resux-foreign-check-fix");
    const before = (await readdir(root)).sort();

    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["check", root, "--fix"])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    expect(process.exitCode).toBe(1);
    expect(stderr.lines.join("\n")).toContain("Nothing was written.");
    expect((await readdir(root)).sort()).toEqual(before);
  }, 60000);

  it("still scaffolds a project that is one, so the refusal is about the directory and not about the command", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-real-project-"));
    temps.push(root);
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "real", private: true, dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");

    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["check", root, "--fix"])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    // The config and the dependency are the two markers, so the command runs: a directory that has them is a Resux
    // project even when the rest of the scaffold is missing.
    expect(stderr.lines.join("\n")).not.toContain("is not one");
    expect(await readdir(root)).toContain(".resux");
  }, 60000);

  it("accepts an app that resolves resuxjs from a workspace root it does not declare", async () => {
    // A monorepo: the root package.json declares resuxjs and hoists it, the app package.json does not. That app builds
    // today, so refusing it would be a regression dressed as a safety rule.
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-monorepo-"));
    temps.push(root);
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "monorepo", private: true, dependencies: { resuxjs: "^1.14.0" } }, null, 2)}\n`,
      "utf8",
    );
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "junction");
    const app = path.join(root, "apps", "site");
    await mkdir(path.join(app, "pages"), { recursive: true });
    await writeFile(
      path.join(app, "package.json"),
      `${JSON.stringify({ name: "site", private: true }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(path.join(app, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");

    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["check", app, "--fix"])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    expect(stderr.lines.join("\n")).not.toContain("is not one");
  }, 60000);

  it("reports a package.json that is not JSON in its own words, not as a missing dependency", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-broken-package-json-"));
    temps.push(root);
    await writeFile(path.join(root, "package.json"), "{ name: not json\n", "utf8");
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
    const before = (await readdir(root)).sort();

    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["build", root])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    const printed = stderr.lines.join("\n");
    expect(process.exitCode).toBe(1);
    expect(printed).toContain("could not be read");
    // The diagnosis has to be the parse error, not the dependency it would also be missing.
    expect(printed).not.toContain("does not list");
    expect(stackFrames(printed)).toEqual([]);
    expect((await readdir(root)).sort()).toEqual(before);
  }, 60000);
});
