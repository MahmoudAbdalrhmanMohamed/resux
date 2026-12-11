import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProject } from "resuxjs/compiler";

// A folder the compiler can see and cannot read used to compile to no pages: the build succeeded and the app answered
// 404 for every route, with nothing said. A folder that is not there is a different thing and still builds, because a
// project without layouts or without server routes is normal.
async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-unreadable-dir-"));
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

describe("a source folder the compiler cannot read", () => {
  it("stops the build naming the folder instead of compiling an app with no routes", async () => {
    // A file where the pages folder belongs fails the same way on every platform (ENOTDIR).
    const root = await project({ pages: "not a directory\n" });
    await expect(buildProject(root)).rejects.toThrow(/Cannot read .*pages: the page scan could not list it/);
  }, 60_000);

  it("still builds a project that simply has no pages folder", async () => {
    const root = await project({ "pages/index.vue": "<template><main>home</main></template>\n" });
    await expect(buildProject(root)).resolves.toBeTruthy();
  }, 60_000);
});
