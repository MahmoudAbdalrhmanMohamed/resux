import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";

// An unreadable file under pages, components, server/api or i18n has to fail the scan rather than be skipped. These
// cases hold that end to end through scanProject, whichever reader reaches the file first: the name readers throw for a
// folder or entry they cannot read themselves now that they go through the shared read guard, and scanContentFiles
// throws for the file it cannot read. A regression on either side turns one of these red instead of a build passing on
// content nobody read.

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

async function projectWith(dir: string, file: string, content: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-secondary-reader-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>ok</main></template>\n");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "secondary", private: true, type: "module" }));
  await mkdir(path.join(root, dir), { recursive: true });
  const target = path.join(root, dir, file);
  await writeFile(target, content);
  locked.push(target);
  await chmod(target, 0o000);
  return root;
}

describe("an unreadable file in a scanned tree fails the scan", () => {
  posixOnly("an unreadable page fails the scan", async () => {
    const root = await projectWith("pages", "locked.vue", "<template><main>casino</main></template>\n");
    expect(() => scanProject(root)).toThrow(/Cannot scan pages[/\\]locked\.vue/);
  }, 30_000);

  posixOnly("an unreadable component fails the scan", async () => {
    const root = await projectWith("components", "Locked.vue", "<template><main>casino</main></template>\n");
    expect(() => scanProject(root)).toThrow(/Cannot scan components[/\\]Locked\.vue/);
  }, 30_000);

  posixOnly("an unreadable api route fails the scan", async () => {
    const root = await projectWith("server/api", "locked.get.ts", "export default defineEventHandler(() => ({}));\n");
    expect(() => scanProject(root)).toThrow(/Cannot scan server[/\\]api[/\\]locked\.get\.ts/);
  }, 30_000);

  posixOnly("an unreadable translation file fails the scan", async () => {
    const root = await projectWith("i18n", "en.json", '{"word":"online casino jackpot"}\n');
    // The translation reader is the one that names the file by its full path, so this allows a prefix where the other
    // three cases do not need one.
    expect(() => scanProject(root)).toThrow(/Cannot scan .*i18n[/\\]en\.json/);
  }, 30_000);
});
