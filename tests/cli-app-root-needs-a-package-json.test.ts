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
  // Named, and named the way the person reached it: the command ran in this directory, so "this directory" is its name.
  // An absolute path here was the machine's temp directory, which told the reader nothing they could not see.
  expect(output).toContain("this directory");
  expect(output, "the refusal prints no absolute path").not.toContain(root);
  expect(output, "the refusal prints no Windows separator").not.toContain("\\");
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
  expect(output).toContain("this directory");
  expect(output, "the refusal prints no absolute path").not.toContain(root);
  expect(output, "the refusal prints no Windows separator").not.toContain("\\");
});

it("names a subdirectory it refuses, relative to where the command ran", async () => {
  // The branch "this directory" does not reach: the command runs beside the app and names it, so the refusal has to
  // carry the relative name the person typed. This is the case that would have caught the absolute path before CI did.
  const parent = await mkdtemp(path.join(os.tmpdir(), "resux-no-package-json-parent-"));
  roots.push(parent);
  const root = path.join(parent, "child-app");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");

  const result = runCli(["build", "child-app"], parent);
  const output = `${result.stdout}${result.stderr}`;
  expect(result.status).not.toBe(0);
  expect(output).toContain("has no package.json");
  expect(output, "the refusal names the directory the person named").toContain("child-app");
  expect(output, "the refusal prints no absolute path").not.toContain(parent);
  expect(output, "the refusal prints no Windows separator").not.toContain("\\");
});
