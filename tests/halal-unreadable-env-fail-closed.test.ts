import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";

// A .env file sits at the project root, which is outside every folder the content scanner walks, so its names are read
// in one place only: scanEnvNames. That reader wrapped its whole loop in a single try/catch, so a .env it could not
// read produced an empty list and the project went on to be reported clean with the env rules never consulted. An
// unreadable file is not an empty file.

const posixOnly = it.skipIf(process.platform === "win32");
const roots: string[] = [];
const locked: string[] = [];

afterEach(async () => {
  for (const target of locked.splice(0)) {
    await chmod(target, 0o644).catch(() => {});
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-env-scan-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "env-scan", private: true, type: "module" }));
  return root;
}

describe("an env file the scanner cannot read", () => {
  posixOnly("fails the scan and names the file instead of reporting no env names", async () => {
    const root = await project();
    // .env is in .gitignore in most projects, which is exactly why this one matters: the content scanner skips an
    // ignored path, so scanEnvNames is the only reader left, and its silent catch was the only thing between an
    // unreadable file and a clean verdict.
    await writeFile(path.join(root, ".gitignore"), ".env\n");
    const envFile = path.join(root, ".env");
    await writeFile(envFile, "VITE_GAMBLING_PARTNER=1\n");
    locked.push(envFile);
    await chmod(envFile, 0o000);

    expect(() => scanProject(root)).toThrow(/Cannot scan .*\.env/);
  }, 30_000);

  it("still reads the names from a readable env file", async () => {
    const root = await project();
    await writeFile(path.join(root, ".env"), "VITE_GAMBLING_PARTNER=1\nPLAIN_NAME=2\n");

    expect(scanProject(root).envNames).toEqual(["VITE_GAMBLING_PARTNER", "PLAIN_NAME"]);
  }, 30_000);
});
