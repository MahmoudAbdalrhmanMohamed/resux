import { spawnSync } from "node:child_process";
import path from "node:path";

// Both checks that install the framework the way a user does - the template check and the isolated installer check -
// start from a packed tarball rather than from the working tree, so they both need this and neither should carry its
// own copy of it.
export function packFramework({ repoRoot, npmExecutable, npmPrefixArgs }) {
  const result = spawnSync(npmExecutable, [...npmPrefixArgs, "pack"], { cwd: repoRoot, encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? "");
    process.stderr.write(result.stdout ?? "");
    process.exit(result.status ?? 1);
  }
  const tarballName = extractLastNonEmptyLine(result.stdout ?? "");
  if (!tarballName) {
    console.error("Failed to determine tarball name from npm pack output.");
    process.exit(1);
  }
  return path.resolve(repoRoot, tarballName);
}

function extractLastNonEmptyLine(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .pop();
}
