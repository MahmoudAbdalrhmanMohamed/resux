import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// An app root with a config and a pages tree but no package.json used to start the dev server anyway: it bound its
// port, then spent every rebuild self-hosting fonts and never answered a request. A person who ran `resux dev` in the
// wrong directory saw a server that looked alive and did nothing. The command now refuses in one sentence, naming the
// directory it looked in.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function runCli(args: string[], cwd: string) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024
  });
}

it("refuses dev in a directory that has no package.json, and names it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-no-package-json-"));
  roots.push(root);
  // Everything a project looks like except the file that makes it one: the shape that used to loop.
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");

  const result = runCli(["dev", ".", "--port", "4399"], root);
  const output = `${result.stdout}${result.stderr}`;
  expect(result.status).not.toBe(0);
  expect(output).toContain("has no package.json");
  expect(output).toContain(root);
  // It has to say so and stop: a process that is still running after the refusal is the loop wearing a message.
  expect(output).not.toContain("Resux dev server running");
});

it("refuses build in the same directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-no-package-json-"));
  roots.push(root);
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");

  const result = runCli(["build", "."], root);
  const output = `${result.stdout}${result.stderr}`;
  expect(result.status).not.toBe(0);
  expect(output).toContain("has no package.json");
  expect(output).toContain(root);
});
