import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runResuxCli } from "../src/cli.ts";

const tempRoots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await chmod(path.join(root, ".resux-nitro", "plugins", "resux-halal-guard.ts"), 0o644).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

const guardFile = (root: string): string => path.join(root, ".resux-nitro", "plugins", "resux-halal-guard.ts");

// A read-only file stops a write for an unprivileged user only. As root the old code would pass this test, which would
// make it prove nothing, so the case is skipped rather than silently green. Windows does stop the write here: chmod
// 0444 sets the read-only attribute on the file itself, and opening a read-only file for writing fails, so this case is
// real on every platform and is not guarded on win32.
const runningAsRoot = typeof process.getuid === "function" && process.getuid() === 0;

describe("cli framework-owned files on a read-only app", () => {
  it.skipIf(runningAsRoot)("leaves the halal guard alone when it already matches, so a boot does not fail on a file it cannot write", async () => {
    const root = await createMinimalProject("resux-readonly-boot");
    await runResuxCli(["prepare", root]);
    const before = await readFile(guardFile(root), "utf8");
    // A read-only file stands in for a read-only root filesystem: rewriting it fails the way a container fails.
    await chmod(guardFile(root), 0o444);

    await runResuxCli(["prepare", root]);

    // The CLI reports a failure by setting the exit code rather than throwing, so the code is the assertion.
    expect(process.exitCode ?? 0).toBe(0);
    expect(await readFile(guardFile(root), "utf8")).toBe(before);
  });

  it("still rewrites the halal guard when its contents differ", async () => {
    const root = await createMinimalProject("resux-rewrite-guard");
    await runResuxCli(["prepare", root]);
    await writeFile(guardFile(root), "// stale guard\n", "utf8");

    await runResuxCli(["prepare", root]);

    const after = await readFile(guardFile(root), "utf8");
    expect(after).not.toBe("// stale guard\n");
    expect(after.length).toBeGreaterThan("// stale guard\n".length);
  });
});

async function createMinimalProject(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  tempRoots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "layouts"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "layouts", "default.vue"), "<template><div><slot /></div></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({
      name: "resux-read-only-boot-test",
      private: true,
      type: "module",
      scripts: { prepare: "resux prepare" },
      dependencies: { resuxjs: "workspace:*" },
    }, null, 2)}\n`,
    "utf8",
  );
  return root;
}
