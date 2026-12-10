import { describe, expect, it, afterEach, vi } from "vitest";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// A file or folder the scanner cannot read used to be dropped from the scan without a word, so its content shipped
// unscanned and the build passed. Halal Core does not skip part of a file, and an unreadable entry is not a smaller
// exception: every file inside a folder it cannot read would go unscanned too.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    // Simulates the entry going away between listing the folder and reading the entry, the one way an entry that was
    // just listed can still fail to be read.
    lstatSync: (target: Parameters<typeof actual.lstatSync>[0], options?: Parameters<typeof actual.lstatSync>[1]) => {
      if (String(target).endsWith(`${path.sep}ghost.vue`)) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${String(target)}'`), { code: "ENOENT" });
      }
      return actual.lstatSync(target, options as never);
    },
  };
});

const { scanContentFiles } = await import("../src/halal-core/scanner/scanContent.js");

// Windows does not deny a read when a file or folder is chmod 000; it only sets the read-only attribute, which stops
// writes. The permission cases below need a platform that actually refuses the read, so they run on POSIX only.
const posixOnly = it.skipIf(process.platform === "win32");

const roots: string[] = [];
const lockedFiles: string[] = [];
const lockedDirectories: string[] = [];

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-unreadable-scan-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  return root;
}

function lockFile(target: string): Promise<void> {
  lockedFiles.push(target);
  return chmod(target, 0o000);
}

afterEach(async () => {
  // Restore permissions first so the cleanup can remove the entries.
  for (const target of lockedDirectories.splice(0)) {
    await chmod(target, 0o755).catch(() => {});
  }
  for (const target of lockedFiles.splice(0)) {
    await chmod(target, 0o644).catch(() => {});
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("a source file the scanner cannot read", () => {
  posixOnly("fails the scan and names the file instead of scanning nothing", async () => {
    const root = await project();
    await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");
    const locked = path.join(root, "pages", "locked.vue");
    await writeFile(locked, "<template><main><p>casino</p></main></template>\n");
    await lockFile(locked);

    expect(() => scanContentFiles(root, root)).toThrow(/Cannot scan .*locked\.vue/);
  }, 30_000);

  it("still scans a readable project", async () => {
    const root = await project();
    await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");

    const results = scanContentFiles(root, root);
    expect(results.length).toBeGreaterThan(0);
    expect(results.some((entry) => entry.file === "pages/page.vue")).toBe(true);
  }, 30_000);
});

describe("a folder the scanner cannot read", () => {
  posixOnly("fails the scan and names the folder instead of scanning nothing", async () => {
    const root = await project();
    await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");
    const locked = path.join(root, "pages", "locked");
    await mkdir(locked, { recursive: true });
    await writeFile(path.join(locked, "hidden.vue"), "<template><main><p>casino</p></main></template>\n");
    lockedDirectories.push(locked);
    await chmod(locked, 0o000);

    expect(() => scanContentFiles(root, root)).toThrow(/Cannot scan .*pages[/\\]locked: the directory could not be read/);
  }, 30_000);
});

describe("an entry the scanner cannot read", () => {
  it("fails the scan and names the entry instead of scanning nothing", async () => {
    const root = await project();
    await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");
    await writeFile(path.join(root, "pages", "ghost.vue"), "<template><main><p>home</p></main></template>\n");

    expect(() => scanContentFiles(root, root)).toThrow(/Cannot scan .*ghost\.vue: the entry could not be read/);
  }, 30_000);
});

describe("a file whose first bytes cannot be read", () => {
  posixOnly("fails the scan and names the file instead of treating it as binary and leaving it out", async () => {
    const root = await project();
    await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");
    // No scan extension, so the scanner sniffs the first bytes to decide whether it is text.
    const locked = path.join(root, "pages", "unknown-asset");
    await writeFile(locked, "casino\n");
    await lockFile(locked);

    expect(() => scanContentFiles(root, root)).toThrow(/Cannot scan .*unknown-asset: the first bytes could not be read/);
  }, 30_000);
});
