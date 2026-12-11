// Records the literal-run hashes of the framework's own Halal Core files into dist, right after the build.
// The built-output scan leaves out only runs that appear in this manifest, so a rule file changed after the
// build no longer matches it and is scanned.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const halalCore = path.join(rootDir, "dist", "halal-core");
const { recordFrameworkRuns, FRAMEWORK_RUNS_MANIFEST, MANIFEST_VERSION } = await import(
  pathToFileURL(path.join(halalCore, "scanner", "frameworkOwnLines.js")).href
);

const { runs, files, sources } = recordFrameworkRuns(halalCore);
const target = path.join(halalCore, "scanner", FRAMEWORK_RUNS_MANIFEST);
await mkdir(path.dirname(target), { recursive: true });
await writeFile(target, `${JSON.stringify({ version: MANIFEST_VERSION, files, runs, sources })}\n`);
console.log(`[record-halal-runs] ${runs.length} runs from ${files} files -> ${path.relative(rootDir, target)}`);
