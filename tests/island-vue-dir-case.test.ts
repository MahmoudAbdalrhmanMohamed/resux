import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// The island folder was read as the literal path `islands/vue`. On macOS and Windows `islands/Vue` IS that folder, so a
// project written that way mounted on the author's machine and served nothing on Linux, where CI runs. Discovery now
// reads any directory whose name case-folds to `vue`, so the two spellings behave the same everywhere, and the
// misplaced-file warning skips both because both mount.

const roots: string[] = [];

beforeEach(() => {
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

const ISLAND = `<template>
  <div class="counter">counter</div>
</template>
`;

async function createProject(islandPaths: string[]): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-case-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "island-case", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  for (const islandPath of islandPaths) {
    await mkdir(path.dirname(path.join(root, islandPath)), { recursive: true });
    await writeFile(path.join(root, islandPath), ISLAND, "utf8");
  }
  return root;
}

function islandWarnings(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map((call) => String(call[0] ?? "")).filter((message) => message.includes("is not rendered as an island"));
}

describe("the island folder written as islands/Vue", () => {
  it("mounts the island and says nothing about it being misplaced", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject(["islands/Vue/Counter.vue"]);
    const result = await buildProject(root);

    // Proves the file mounts, not merely that the warning is quiet: it is in the island manifest the runtime mounts from.
    const island = result.vueIslands.find((record) => record.name === "Counter");
    expect(island).toBeDefined();
    expect(island!.file.replace(/\\/g, "/")).toContain("islands/Vue/Counter.vue");
    expect(islandWarnings(warn)).toHaveLength(0);
  }, 180_000);

  // Skipped on Windows by name: `islands/vue` and `islands/Vue` are one folder on a case-insensitive filesystem, so
  // this project cannot be written there. Coverage of the case-folded scan itself is the test above, which runs
  // everywhere, and the Linux job covers this shape.
  it.skipIf(process.platform === "win32")("reads both spellings in one project when the filesystem keeps them apart", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createProject(["islands/vue/Alpha.vue", "islands/Vue/Beta.vue"]);
    const result = await buildProject(root);

    expect(result.vueIslands.map((record) => record.name).sort()).toEqual(["Alpha", "Beta"]);
    expect(islandWarnings(warn)).toHaveLength(0);
  }, 180_000);

  // The collision is built from two file names rather than two folders differing only by case, because on Windows
  // `islands/vue` and `islands/Vue` are one folder: the case-differing pair cannot exist there, so a test built on it
  // would prove the rule only where the filesystem is case-sensitive. `a-b.vue` and `a_b.vue` are two distinct files on
  // every platform, and pascalCase drops the separator, so both produce the island name `AB` everywhere.
  it("fails the build naming both files when two produce one island name", async () => {
    const root = await createProject(["islands/vue/a-b.vue", "islands/vue/a_b.vue"]);
    const failure = await buildProject(root).then(() => "", (error: Error) => error.message);
    expect(failure).toContain("Two island files produce the island name AB");
    // Both files, so the reader can see which two to reconcile, in a stable order.
    expect(failure).toContain("islands/vue/a-b.vue and islands/vue/a_b.vue");
  }, 180_000);

async function createSymlinkedProject(linkName: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-link-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "island-link", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  // The island folder is a link to a folder inside the project, which is how one islands tree is shared between apps.
  await mkdir(path.join(root, "shared", "vue"), { recursive: true });
  await writeFile(path.join(root, "shared", "vue", "Counter.vue"), ISLAND, "utf8");
  await mkdir(path.join(root, "islands"), { recursive: true });
  await symlink(path.join("..", "shared", "vue"), path.join(root, "islands", linkName), "dir");
  return root;
}

describe("a symlinked island folder", () => {
  it("mounts through a link named vue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createSymlinkedProject("vue");
    const result = await buildProject(root);

    expect(result.vueIslands.map((record) => record.name)).toEqual(["Counter"]);
    expect(islandWarnings(warn)).toHaveLength(0);
  }, 180_000);

  it("mounts through a link named Vue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const root = await createSymlinkedProject("Vue");
    const result = await buildProject(root);

    expect(result.vueIslands.map((record) => record.name)).toEqual(["Counter"]);
    expect(islandWarnings(warn)).toHaveLength(0);
  }, 180_000);
});

async function createBrokenLinkProject(linkTarget: string, extraFile?: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-link-bad-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "island-link-bad", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  if (extraFile) {
    await writeFile(path.join(root, extraFile), "# readme\n", "utf8");
  }
  await mkdir(path.join(root, "islands"), { recursive: true });
  await symlink(linkTarget, path.join(root, "islands", "vue"), "dir");
  return root;
}

// Both shapes below are POSIX-only. On Windows a directory link that targets a file, and a relative link that points
// at itself, cannot be traversed: `stat` gives ENOENT, the scan reads ENOENT as "no islands here", and the build
// succeeds. That is what base did there too, because base's readdir on the same path also failed with ENOENT. So the
// two are skipped by name rather than left to fail on a machine that cannot express the shape; the plain-file test
// after them pins the same throw and runs on every platform.
describe.skipIf(process.platform === "win32")("a link named islands/vue that cannot be read", () => {
  it("stops the build naming the path when the link loops", async () => {
    const root = await createBrokenLinkProject("vue");
    const failure = await buildProject(root).then(() => "", (error: Error) => error.message);
    expect(failure).toContain("islands/vue");
    expect(failure).toContain("could not resolve the link");
  }, 180_000);

  it("stops the build naming the path when the link points at a file", async () => {
    const root = await createBrokenLinkProject("../README.md", "README.md");
    const failure = await buildProject(root).then(() => "", (error: Error) => error.message);
    expect(failure).toContain("islands/vue");
    expect(failure).toContain("not a folder");
  }, 180_000);
});

async function createFileInPlaceOfFolder(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-file-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "island-file", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await mkdir(path.join(root, "islands"), { recursive: true });
  await writeFile(path.join(root, "islands", "vue"), "not a folder\n", "utf8");
  return root;
}

describe("a plain file named islands/vue", () => {
  it("stops the build naming the path instead of reading as no islands", async () => {
    const root = await createFileInPlaceOfFolder();
    const failure = await buildProject(root).then(() => "", (error: Error) => error.message);
    expect(failure).toContain("islands/vue");
    expect(failure).toContain("is not a folder");
  }, 180_000);
});
});
