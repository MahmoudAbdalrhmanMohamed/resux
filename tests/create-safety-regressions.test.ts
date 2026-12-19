import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveCreateRoot, runCreateResux } from "../src/create.js";

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("create command safety regressions", () => {
  it("refuses --force through a symbolic-link target without deleting its contents", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-create-symlink-"));
    tempRoots.push(root);
    const victim = path.join(root, "victim");
    const linkedTarget = path.join(root, "linked-project");
    const sentinel = path.join(victim, "keep.txt");
    await mkdir(victim, { recursive: true });
    await writeFile(sentinel, "keep-me\n", "utf8");
    await symlink(victim, linkedTarget, "dir");

    await expect(runCreateResux([
      linkedTarget,
      "--yes",
      "--no-install",
      "--force",
    ])).rejects.toThrow("symbolic link");

    await expect(readFile(sentinel, "utf8")).resolves.toBe("keep-me\n");
  });

  it("refuses --force when any existing parent path component is a symbolic link", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-create-parent-symlink-"));
    tempRoots.push(root);
    const victim = path.join(root, "victim");
    const realProject = path.join(victim, "project");
    const linkedParent = path.join(root, "linked-parent");
    const target = path.join(linkedParent, "project");
    const sentinel = path.join(realProject, "keep.txt");

    await mkdir(realProject, { recursive: true });
    await writeFile(sentinel, "keep-parent-target\n", "utf8");
    await symlink(victim, linkedParent, "dir");

    await expect(runCreateResux([
      target,
      "--yes",
      "--no-install",
      "--force",
    ])).rejects.toThrow("symbolic link component");

    await expect(readFile(sentinel, "utf8")).resolves.toBe("keep-parent-target\n");
  });

  it("resolves a platform alias at the filesystem root, which is how macOS reaches its temp directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-create-root-alias-"));
    tempRoots.push(root);
    // macOS spells its temp directory /var/folders/..., and /var is a link to /private/var, so every fixture made with
    // mkdtemp sits behind a link. The same shape stands here with the fixture as the filesystem root, because the real
    // root cannot be written to from a test.
    const realVar = path.join(root, "private", "var");
    const spelledVar = path.join(root, "var");
    await mkdir(realVar, { recursive: true });
    await symlink(realVar, spelledVar, "dir");

    const spelled = path.join(spelledVar, "T", "app");
    // The fixture itself can sit behind a link when the machine's own temp directory does, so the expected path is the
    // resolved one too, by the platform's own resolver - the one create uses.
    const expected = path.join(realpathSync.native(realVar), "T", "app");
    // The scaffold is created where the link points, which is the path the symlink guard then checks. --force does not
    // change this: the alias is the platform's own, not a link to a directory the user never named.
    await expect(resolveCreateRoot(spelled, { filesystemRoot: root })).resolves.toBe(expected);
    await expect(resolveCreateRoot(spelled, { force: true, filesystemRoot: root })).resolves.toBe(expected);
  });

  it("resolves a link below the filesystem root, so a project can be created where the link points", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-create-nested-link-"));
    tempRoots.push(root);
    const parent = path.join(root, "parent");
    const victim = path.join(parent, "victim");
    const linkedParent = path.join(parent, "linked-parent");
    await mkdir(victim, { recursive: true });
    await symlink(victim, linkedParent, "dir");

    const target = path.join(linkedParent, "project");
    await expect(resolveCreateRoot(target, { filesystemRoot: root })).resolves.toBe(
      path.join(realpathSync.native(victim), "project"),
    );
  });

  it("keeps a link below the filesystem root when --force is set, so the guard still refuses it", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-create-nested-link-force-"));
    tempRoots.push(root);
    const parent = path.join(root, "parent");
    const victim = path.join(parent, "victim");
    const linkedParent = path.join(parent, "linked-parent");
    await mkdir(victim, { recursive: true });
    await symlink(victim, linkedParent, "dir");

    const target = path.join(linkedParent, "project");
    await expect(resolveCreateRoot(target, { force: true, filesystemRoot: root })).resolves.toBe(target);
  });
});
