// Assets a module ships next to its compiled code: the compiler treats a module's component entry as a .vue file, so
// the file has to exist in the published package, not only in src. Copies every src/**/*.vue into the same path
// under dist.
import { copyFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(projectRoot, "src");
const distRoot = path.join(projectRoot, "dist");

const copied = [];

async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(absolute);
      continue;
    }
    if (!entry.name.endsWith(".vue")) {
      continue;
    }
    const relative = path.relative(sourceRoot, absolute);
    const target = path.join(distRoot, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(absolute, target);
    copied.push(relative);
  }
}

await walk(sourceRoot);
console.log(`[copy-module-assets] copied ${copied.length} component file(s): ${copied.join(", ")}`);
