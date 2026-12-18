import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// `resux check --ai-delivery` is documented as adding "the AI delivery report: what a crawler that does not run
// JavaScript receives from each page of the build", and nothing exercised it. This runs the real CLI twice on one app
// and asserts on the section the flag adds, so the test is about the report a reader gets rather than about the flag
// parsing. The app is not built, which is the honest state a first run is in: the report says what it could not check
// instead of staying silent.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-cli-ai-delivery-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "cli-ai-delivery", private: true, type: "module", dependencies: { resuxjs: "1.14.0" } }),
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

describe("resux check --ai-delivery", () => {
  it("adds the AI delivery section, and says what it could not check", async () => {
    const root = await createApp();

    const withoutFlag = runCheck(root, []);
    expect(withoutFlag, "no AI delivery section without the flag").not.toContain("AI delivery");

    const withFlag = runCheck(root, ["--ai-delivery"]);
    expect(withFlag, "the section the flag adds").toContain("AI delivery");
    const section = withFlag.slice(withFlag.indexOf("AI delivery"));
    expect(section, "the section reports on the build's HTML").toMatch(/\.output\/public/);
  }, 120_000);
});
