import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDevVitePlugins } from "../src/cli.js";
import { createDevHalalInlinedModuleGuard, halalInlinedModuleGuard, rootRelativeSpecifierPath } from "../src/compiler/halalInlinedModuleGuard.js";

// `resux dev` compiles the client modules with a vite dev server instead of the production bundler, so the guard that
// stops the build on an unreadable module has to sit in that config as well. Otherwise the dev report says allowed for
// a module the build refuses, and a verdict that disagrees with the build is the problem the guard exists to remove.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function write(root: string, file: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text, "utf8");
}

async function project(name: string): Promise<string> {
  const base = await mkdtemp(path.join(os.tmpdir(), `resux-dev-guard-${name}-`));
  roots.push(base);
  const root = path.join(base, "app");
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "resux.config.ts", "export default defineResuxConfig({})\n");
  await write(root, "shared/.keep", "");
  // The dev build writes the page's client modules here, one file per handler; the dev server serves them from
  // .resux/vite-client as its root.
  await write(root, ".resux/vite-client/handlers/m0.mjs", 'import { label } from "../../../shared/label.ts";\nexport const text = label;\n');
  return root;
}

/** Loads a module through a real vite dev server configured the way `resux dev` configures it, and returns the error. */
async function devRequest(root: string, url: string): Promise<string> {
  const { createServer } = await import("vite");
  const outDir = path.join(root, ".resux");
  const server = await createServer({
    root: path.join(outDir, "vite-client"),
    configFile: false,
    publicDir: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, watch: null },
    // The dev server's own plugin list, not a copy of it.
    plugins: createDevVitePlugins(root, outDir, { name: "test:noop" }) as never[],
  });
  try {
    await server.transformRequest(url);
    return "";
  } catch (error) {
    return String(error);
  } finally {
    await server.close();
  }
}

describe("a module the content scan never reads, served by the dev server", () => {
  it("is refused with the same sentence the build prints", async () => {
    const root = await project("escape");
    const outside = path.join(path.dirname(root), "outside");
    await write(outside, "label.ts", 'export const label = "Casino roulette blackjack";\n');
    await symlink(path.join(outside, "label.ts"), path.join(root, "shared", "label.ts"), "file");

    const failure = await devRequest(root, "/handlers/m0.mjs");
    expect(failure).toContain("a module Halal Core does not scan");
    expect(failure).toContain("it resolves outside the project root, through a symlink");
    expect(failure).toContain("shared/label.ts");
  }, 180000);

  it("exempts the build's own output when the id and the output directory are spelled differently", async () => {
    // One directory, two spellings: a Windows short name beside its long name, a junction, a drive letter in the other
    // case, or a temp path reached through a link. The dev server's root and the id it resolves can disagree about which
    // spelling they use, and a containment test on the strings then calls the server's own generated module an escape.
    // This is the shape that failed on Windows, reproduced on POSIX by reaching the same directory through a symlink.
    const root = await project("outdir-spelling");
    const linkedRoot = path.join(path.dirname(root), "linked-app");
    await symlink(root, linkedRoot, "dir");
    const outDir = path.join(root, ".resux");
    const plugin = createDevHalalInlinedModuleGuard(root, outDir) as {
      resolveId: (this: unknown, source: string, importer: string) => Promise<unknown>;
    };
    const id = path.join(linkedRoot, ".resux", "vite-client", "handlers", "m0.mjs");
    const context = { resolve: async () => ({ id }) };

    const verdict = await plugin.resolveId.call(context, "/handlers/m0.mjs", path.join(outDir, "vite-client", "index.html"));
    expect(verdict).toBeNull();
  }, 180000);

  it("lets a link that stays inside the project through, the way the build does", async () => {
    const root = await project("inside");
    await write(root, "content/label.ts", 'export const label = "Casino roulette blackjack";\n');
    await symlink(path.join(root, "content", "label.ts"), path.join(root, "shared", "label.ts"), "file");

    // Read by the scan, so the dev server serves it: the two paths agree.
    expect(await devRequest(root, "/handlers/m0.mjs")).toBe("");
  }, 180000);
});

describe("the root and the file are compared in the same form", () => {
  // The guard was handed an output directory in one spelling and a file in another, compared them as strings, and judged
  // the build's own generated module outside the build. On POSIX both realpath implementations agree, so what this pins
  // is the symmetry: a trailing separator, a path reached through a symlinked parent, and the plain form all have to
  // reach the same verdict for a file that really is inside the output directory.
  it("exempts a generated module whatever spelling the output directory arrives in", async () => {
    const root = await project("root-spelling");
    const generated = path.join(root, ".resux", "vite-client", "handlers", "m0.mjs");
    const linkedParent = path.join(path.dirname(root), "linked-parent");
    await symlink(path.dirname(root), linkedParent, "dir");
    const spellings = [root, `${root}${path.sep}`, path.join(linkedParent, "app")];

    for (const spelling of spellings) {
      const violations: string[] = [];
      const plugin = halalInlinedModuleGuard(root, path.join(spelling, ".resux"), violations) as {
        resolveId: (this: unknown, source: string, importer: string) => Promise<unknown>;
      };
      const context = { resolve: async () => ({ id: generated }) };
      await plugin.resolveId.call(context, "./handlers/m0.mjs", path.join(root, ".resux", "vite-client", "index.html"));
      expect(violations, `output directory spelled ${spelling}`).toEqual([]);
    }
  }, 180000);
});

describe("a root-relative specifier", () => {
  // The rule itself, as a rule: a leading separator is dropped and the rest is joined to the project root. This fails on
  // POSIX too if the code ever hands a rooted specifier to path.resolve, because resolve discards the root and answers
  // with the specifier alone, while join answers with the path inside the project.
  it("is joined to the project root, never resolved against the drive", () => {
    // What this pins: a rooted specifier is joined to the root, not resolved away from it. A resolve would answer
    // "/handlers/m0.mjs" on POSIX and "C:\\handlers\\m0.mjs" on Windows, and both are rejected by the joined expectation
    // below. The root is built with the platform's own helpers and never written as a POSIX literal: a literal like
    // "/tmp/app" comes back drive-qualified on Windows, and the case then fails over the spelling of the test's own
    // fixture instead of over the rule. Do not replace appRoot with a hardcoded path.
    const appRoot = path.join(os.tmpdir(), "resux-guard-rule-app");
    expect(rootRelativeSpecifierPath(appRoot, "/handlers/m0.mjs")).toBe(path.join(appRoot, "handlers", "m0.mjs"));
    expect(rootRelativeSpecifierPath(appRoot, "/")).toBe(path.join(appRoot));
    if (process.platform === "win32") {
      // A backslash is a separator only on Windows; on POSIX it is a character in a file name, so the case is asserted
      // where it means what it says.
      expect(rootRelativeSpecifierPath(appRoot, "\\handlers\\m0.mjs")).toBe(path.join(appRoot, "handlers", "m0.mjs"));
    }
  });

  it("resolves inside the project root rather than at the drive root", async () => {
    // The compiler writes "/handlers/m0.mjs" for the client modules it emits. That is a URL path into the project, not
    // a path on a drive, and on Windows path.resolve reads the leading separator as absolute on the current drive: the
    // file lands outside the root and the guard refuses the build's own output. Resolved against the project root it is
    // inside, on both platforms, which is what this pins.
    const root = await project("root-relative");
    await write(root, ".gitignore", "handlers\n");
    await write(root, "handlers/m0.mjs", "export const text = 'x';\n");

    const violations: string[] = [];
    const plugin = halalInlinedModuleGuard(root, path.join(root, ".resux"), violations) as {
      resolveId: (this: unknown, source: string, importer: string) => Promise<unknown>;
    };
    // A bundler that hands the specifier back unresolved, which is the shape that broke: the guard has to place it.
    const context = { resolve: async () => ({ id: "/handlers/m0.mjs" }) };
    await plugin.resolveId.call(context, "/handlers/m0.mjs", path.join(root, ".resux", "vite-client", "index.html"));

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("handlers/m0.mjs");
    expect(violations[0]).not.toContain("resolves outside the project root");
  }, 180000);
});
