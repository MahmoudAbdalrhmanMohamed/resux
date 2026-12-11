import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// resolveDirectory returned null for two different things: a directory that resolves outside the project (a legitimate
// skip) and a directory that exists but cannot be resolved at all (a read failure whose contents would go unscanned).
// One return value cannot say both, and the second case was being reported as clean.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    realpathSync: (target: Parameters<typeof actual.realpathSync>[0], options?: Parameters<typeof actual.realpathSync>[1]) => {
      if (String(target).endsWith(`${path.sep}unresolvable`)) {
        throw Object.assign(new Error(`EACCES: permission denied, realpath '${String(target)}'`), { code: "EACCES" });
      }
      if (String(target).endsWith(`${path.sep}vanished`)) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, realpath '${String(target)}'`), { code: "ENOENT" });
      }
      return actual.realpathSync(target, options as never);
    },
    existsSync: (target: Parameters<typeof actual.existsSync>[0]) => {
      // The vanished directory was listed and is gone by the time it is resolved.
      if (String(target).endsWith(`${path.sep}vanished`)) {
        return false;
      }
      return actual.existsSync(target);
    },
  };
});

const { scanContentFiles } = await import("../src/halal-core/scanner/scanContent.js");

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function projectWith(directory: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-resolve-scan-"));
  roots.push(root);
  await mkdir(path.join(root, "pages", directory), { recursive: true });
  await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");
  await writeFile(path.join(root, "pages", directory, "hidden.vue"), "<template><main><p>casino</p></main></template>\n");
  return root;
}

describe("a directory that exists but cannot be resolved", () => {
  it("fails the scan and names the directory instead of skipping it", async () => {
    const root = await projectWith("unresolvable");

    expect(() => scanContentFiles(root, root)).toThrow(/Cannot scan .*pages[/\\]unresolvable/);
  }, 30_000);

  it("still skips a directory that was listed and is gone, because nothing is left to inspect", async () => {
    const root = await projectWith("vanished");

    const results = scanContentFiles(root, root);
    expect(results.some((entry) => entry.file === "pages/page.vue")).toBe(true);
    expect(results.some((entry) => entry.file.includes("vanished"))).toBe(false);
  }, 30_000);
});
