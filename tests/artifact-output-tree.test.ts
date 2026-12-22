import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { measureMovedSourceMaps, measureTree } from "../scripts/lib/artifact-output-tree.mjs";

// The artifact budget is measured on what a server runs, and the source maps the deploy step moves out of it are
// reported beside that number. Both come from these two functions, so a change to either is measured the same way here
// as in scripts/test-deploy-artifact.mjs: a map inside the artifact counts toward its total, a map moved out does not,
// and a build that moved none reports zero rather than throwing.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function outputTree(): Promise<string> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-artifact-tree-"));
  roots.push(appRoot);
  const server = path.join(appRoot, ".output", "server");
  await mkdir(path.join(server, "chunks", "raw"), { recursive: true });
  await writeFile(path.join(server, "index.mjs"), "x".repeat(100));
  await writeFile(path.join(server, "chunks", "raw", "m1.mjs"), "y".repeat(50));
  await mkdir(path.join(server, "node_modules", "@vue", "server-renderer"), { recursive: true });
  await writeFile(path.join(server, "node_modules", "@vue", "server-renderer", "index.mjs"), "z".repeat(30));
  await writeFile(path.join(server, "node_modules", "@vue", "server-renderer", "index.mjs.map"), "m".repeat(20));
  return appRoot;
}

describe("measuring a build output", () => {
  it("sums the artifact, counts the maps inside it, and names the package they belong to", async () => {
    const appRoot = await outputTree();
    const tree = await measureTree(path.join(appRoot, ".output", "server"));
    expect(tree.total).toBe(200);
    expect(tree.maps).toBe(20);
    expect([...tree.packages]).toEqual([["@vue", 50]]);
  });

  it("reports the maps the deploy step moved out, and zero when it moved none", async () => {
    const appRoot = await outputTree();
    expect(await measureMovedSourceMaps(appRoot)).toBe(0);

    const moved = path.join(appRoot, ".output", "sourcemaps", "server");
    await mkdir(path.join(moved, "chunks"), { recursive: true });
    await writeFile(path.join(moved, "index.mjs.map"), "a".repeat(70));
    await writeFile(path.join(moved, "chunks", "m1.mjs.map"), "b".repeat(40));
    expect(await measureMovedSourceMaps(appRoot)).toBe(110);

    // A map outside the artifact is not a byte the artifact carries.
    const tree = await measureTree(path.join(appRoot, ".output", "server"));
    expect(tree.total).toBe(200);
  });
});
