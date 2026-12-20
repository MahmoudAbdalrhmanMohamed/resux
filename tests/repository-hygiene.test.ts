// A checkout must not carry a developer's install with it. Commit 7508a461 added a `node_modules` symlink to an
// absolute path on one machine, so a fast-forward pull replaced the reader's installed node_modules with a dangling
// link to /workspace/resux/node_modules: nothing resolved until they ran npm ci again, and every install after that
// left the tree showing `D node_modules`. `.gitignore` had `node_modules/`, which matches a directory and not a
// symlink, so the entry was not ignored when it was added.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Windows spells the executable with its extension, so the command is resolved per platform rather than by bare name.
const gitCommand = process.platform === "win32" ? "git.exe" : "git";

function trackedPaths(): string[] {
  const result = spawnSync(gitCommand, ["ls-files", "-z"], { encoding: "utf8" });
  expect(result.status, "git ls-files runs, so an empty read cannot pass for a clean tree").toBe(0);
  const paths = result.stdout.split("\0").filter((entry) => entry.length > 0);
  expect(paths.length, "the repository has tracked files").toBeGreaterThan(100);
  return paths;
}

describe("the repository does not track a dependency install", () => {
  it("tracks no path inside node_modules", () => {
    const offenders = trackedPaths().filter((path) => path.split("/").includes("node_modules"));
    expect(offenders, "no tracked path is a node_modules install or a link to one").toEqual([]);
  });
});
