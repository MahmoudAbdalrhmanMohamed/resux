import { buildProject } from "resuxjs/compiler";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { linkFrameworkIntoAppRoot } from "./app-root-framework.js";

/**
 * A throwaway app built from a file map: every key is a path under the app root, every value its contents. The config,
 * the framework link and the build are the same for every fixture, so they live here rather than in each test file.
 */
export async function buildFixtureApp(
  prefix: string,
  files: Record<string, string>,
  configSource = "export default defineResuxConfig({})",
): Promise<string> {
  return buildFixtureAppIn(path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`), files, configSource);
}

/**
 * The same build at a root the caller chose, so a test can put the app where the platform puts one: macOS ships TMPDIR
 * under `/var`, a symlink to `/private/var`, so a fixture's root has two spellings before any framework code runs.
 */
export async function buildFixtureAppIn(
  root: string,
  files: Record<string, string>,
  configSource = "export default defineResuxConfig({})",
  outDir?: string,
): Promise<string> {
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents, "utf8");
  }
  await writeFile(path.join(root, "resux.config.ts"), configSource, "utf8");
  await linkFrameworkIntoAppRoot(root);
  await buildProject(root, outDir ?? path.join(root, ".resux"));
  return root;
}

/** Every file under a directory, recursively. */
export async function readAllFiles(dir: string, found: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await readAllFiles(full, found);
    } else {
      found.push(full);
    }
  }
  return found;
}
