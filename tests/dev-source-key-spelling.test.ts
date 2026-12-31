import { describe, expect, it } from "vitest";
import { lstat, mkdtemp, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { devSourceKey } from "../src/server/runtime.js";

// The dev watcher compares a snapshot entry with the event for the same save by this key, so the two have to produce the
// same string. An app root with two spellings - a symlink, a Windows short name - makes the plain relative climb out of
// the project, and the entry and its event then never match: the initial path is never consumed and the rebuild is
// judged by mtime instead. The inputs below are built here rather than left to a runner to produce.

describe("the dev watcher's source key, whichever spelling the app root has", () => {
  it("gives one key for one file from either spelling of the root", async () => {
    const real = await mkdtemp(path.join(os.tmpdir(), "resux-dev-key-"));
    await writeFile(path.join(real, "app.vue"), "<template><main /></template>\n");
    const link = `${real}-link`;
    await symlink(real, link, "dir");
    expect((await lstat(link)).isSymbolicLink(), `the fixture root must be reached through a link: ${link}`).toBe(true);

    const file = path.join(real, "app.vue");
    // The two spellings of one tree, in both directions: a root spelled one way and a file the other is one key.
    expect(devSourceKey(link, file)).toBe("app.vue");
    expect(devSourceKey(real, path.join(link, "app.vue"))).toBe(devSourceKey(link, file));
    // And a root with one spelling is unchanged: the key is the plain relative, which is what the watcher already used.
    expect(devSourceKey(real, file)).toBe(path.relative(real, file));
  }, 120_000);
});
