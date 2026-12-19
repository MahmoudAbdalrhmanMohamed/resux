import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// `resux check --debug` is documented as "additional diagnostic output", and until now nothing proved it printed
// anything. It prints one line naming the command, root, output directory, port and host the run resolved - the facts a
// reader needs when a command is doing something they did not expect. This runs the real CLI twice on one app, with and
// without the flag, so the assertion is about the line the flag adds rather than about the flag parsing.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-cli-debug-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "cli-debug", private: true, type: "module", dependencies: { resuxjs: "1.14.0" } }),
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
  return root;
}

function runCheck(root: string, args: string[]): string {
  const result = spawnSync(process.execPath, [path.resolve("dist", "bin.js"), "check", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

describe("resux check --debug", () => {
  it("prints the run's resolved command, root, output directory, port and host", async () => {
    const root = await createApp();
    // The line prints the directory the process actually runs in, and the OS canonicalizes it: on macOS the system temp
    // directory is reached through /var, a link to /private/var. Compare against the resolved form, not the spelling
    // this test handed to spawn. The platform's own resolver, because on Windows the JavaScript one answers with the
    // 8.3 short name while the CLI prints the long one.
    const resolvedRoot = realpathSync.native ? realpathSync.native(root) : realpathSync(root);

    const withoutFlag = runCheck(root, []);
    expect(withoutFlag, "no debug line without the flag").not.toContain("[resux:debug]");

    const withFlag = runCheck(root, ["--debug"]);
    const debugLine = withFlag.split("\n").find((line) => line.includes("[resux:debug]"));
    expect(debugLine, "the debug line the flag adds").toBeTruthy();
    expect(debugLine).toContain("command=check");
    expect(debugLine).toContain(`root=${resolvedRoot}`);
    expect(debugLine).toContain(`outDir=${path.join(resolvedRoot, ".resux")}`);
    expect(debugLine).toContain("port=3000");
    expect(debugLine).toContain("host=localhost");
  }, 120_000);
});
