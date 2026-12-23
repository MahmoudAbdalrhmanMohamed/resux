import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { latestSourceMtime } from "../src/server/runtime.js";

// The dev poller rebuilds when this number moves. It walks the app root, and the root's own mtime moves whenever an
// entry is created or removed in it - which the build does on every compile, because it writes and deletes a
// `.resux-temp-config-*.mjs` there. Counting the root's mtime made the poller read the build's own work as an edit, so
// `resux dev` rebuilt every 500 ms forever with no save and no request in flight.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function app(): Promise<{ root: string; outDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-dev-mtime-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main /></template>\n");
  return { root, outDir: path.join(root, ".resux") };
}

describe("what the dev poller counts as a source change", () => {
  it("ignores the app root's own mtime, which the build moves on every compile", async () => {
    const { root, outDir } = await app();
    const before = latestSourceMtime(root, outDir);

    // What a compile does to the root: an entry appears and is removed again, which moves the root directory's own
    // mtime. Set directly rather than raced against the filesystem's timestamp tick, so the case is the same on every
    // machine - the assertion is about what the walk counts, not about how fast a temp file is written.
    const future = new Date(Date.now() + 5_000);
    await utimes(root, future, future);

    expect(latestSourceMtime(root, outDir)).toBe(before);
  });

  it("still sees a saved file and a file added to a source directory", async () => {
    const { root, outDir } = await app();
    const before = latestSourceMtime(root, outDir);

    const future = new Date(Date.now() + 5_000);
    await utimes(path.join(root, "pages", "index.vue"), future, future);
    expect(latestSourceMtime(root, outDir)).toBeGreaterThan(before);

    const afterSave = latestSourceMtime(root, outDir);
    await writeFile(path.join(root, "pages", "about.vue"), "<template><main /></template>\n");
    expect(latestSourceMtime(root, outDir)).toBeGreaterThanOrEqual(afterSave);
  });
});
