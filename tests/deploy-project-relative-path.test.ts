import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { projectRelativePath } from "../src/deploy/common.js";

// A deploy message names a path inside the build output, and it names it the one way the framework names a path: forward
// slashes, relative to the app root. The helper used to build that itself with `path.relative(...).split(path.sep)`, which
// is right for a plain root and wrong for a namespaced one: `\\?\C:\app` against `\\?\C:\app\.output` is not seen as
// inside, so the message printed the namespaced absolute path instead of the directory the reader knows.
describe("the path a deploy message names", () => {
  it("is relative with forward slashes under a namespaced Windows root", () => {
    const win = path.win32;
    const root = `\\\\?\\${win.join("C:\\Users\\X", "app")}`;
    const target = `\\\\?\\${win.join("C:\\Users\\X", "app", ".output")}`;
    expect(projectRelativePath(root, target)).toBe(".output");
  });

  it("stays relative for the plain root the callers pass", () => {
    // Built the way a real root arrives, on both platforms: os.tmpdir() is absolute everywhere.
    const root = path.join(os.tmpdir(), "resux-deploy-app");
    expect(projectRelativePath(root, path.join(root, ".output"))).toBe(".output");
  });
});
