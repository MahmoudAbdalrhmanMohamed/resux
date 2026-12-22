import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { borrowedResolutionRoot } from "../scripts/vercel-artifact-borrowed-root.mjs";

// The isolated artifact check copies a built function somewhere of its own and serves it there. If a node_modules sits
// above that copy, Node walks into it and the check goes green on a build the deploy could never produce - which is how
// the ui island defect survived. So the script refuses to run in that shape, with exit 2, and this file drives both the
// walk and the refusal rather than trusting the comment that describes them.

describe("a borrowed resolution root is found above the copy", () => {
  it("names the ancestor that carries a node_modules", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-borrowed-"));
    try {
      const ancestor = path.join(root, "ancestor");
      const copy = path.join(ancestor, "function");
      await mkdir(path.join(ancestor, "node_modules"), { recursive: true });
      await mkdir(copy, { recursive: true });
      expect(borrowedResolutionRoot(copy)).toBe(ancestor);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not count the copy's own node_modules, which is the root it is supposed to have", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-borrowed-"));
    try {
      const copy = path.join(root, "function");
      await mkdir(path.join(copy, "node_modules"), { recursive: true });
      expect(borrowedResolutionRoot(copy)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("finds nothing when no ancestor carries one", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-borrowed-"));
    try {
      const copy = path.join(root, "a", "b", "function");
      await mkdir(copy, { recursive: true });
      expect(borrowedResolutionRoot(copy)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("the script refuses to run on a borrowed root", () => {
  const runScript = (isolationBase: string) =>
    spawnSync(process.execPath, ["scripts/test-vercel-island-artifact.mjs", "--app", "does-not-matter"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      env: { ...process.env, RESUX_ARTIFACT_TMP: isolationBase },
      encoding: "utf8",
      timeout: 120_000,
    });

  it("exits 2 when the isolation base sits under a node_modules", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-borrowed-run-"));
    try {
      const base = path.join(root, "base");
      await mkdir(path.join(root, "node_modules"), { recursive: true });
      await mkdir(base, { recursive: true });
      const result = runScript(base);
      expect(result.stderr).toContain("refusing to run");
      expect(result.stderr).toContain(path.join(root, "node_modules"));
      expect(result.status).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not refuse when the isolation base has no borrowed root above it", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-borrowed-run-"));
    try {
      const base = path.join(root, "base");
      await mkdir(base, { recursive: true });
      const result = runScript(base);
      // What comes next is the script's own missing-dist guard when the framework has not been built; the property here
      // is only that the refusal did not fire.
      expect(result.stderr).not.toContain("refusing to run");
      expect(result.stderr).not.toContain(base);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
