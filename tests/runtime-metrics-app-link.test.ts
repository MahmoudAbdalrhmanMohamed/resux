import { mkdir, mkdtemp, readlink, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { linkAppModules } from "../scripts/report-runtime-metrics.mjs";

// The metric builds a default-template app and links this checkout into it as `resuxjs`. A repository whose node_modules
// already holds an entry named resuxjs - a stale link, an `npm link`, a workspace self-reference - used to have that
// entry copied into the app first, so the link to the checkout failed with EEXIST, the failure was swallowed, and the
// app build stopped with "run npm install": a wrong diagnosis of something npm install cannot fix, on a machine that is
// not CI. These cases are the shape of that, without building anything.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

type Entry = "directory" | "dangling-link" | "linked-package";

async function checkout(entries: Record<string, Entry>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-link-test-"));
  roots.push(root);
  const modules = path.join(root, "node_modules");
  await mkdir(modules, { recursive: true });
  for (const [name, kind] of Object.entries(entries)) {
    if (kind === "directory") {
      await mkdir(path.join(modules, name), { recursive: true });
      continue;
    }
    if (kind === "linked-package") {
      // What `npm link` leaves behind: a symlink to a directory that exists somewhere else.
      await mkdir(path.join(root, "linked-checkout"), { recursive: true });
      await symlink(path.join(root, "linked-checkout"), path.join(modules, name), "dir");
      continue;
    }
    await symlink(path.join(root, "gone"), path.join(modules, name), "dir");
  }
  return root;
}

describe("the app the metric builds gets this checkout as resuxjs", () => {
  it("ignores a stale resuxjs entry in the repository's node_modules and links the checkout instead", async () => {
    const root = await checkout({ vue: "directory", resuxjs: "dangling-link" });
    const appModules = path.join(root, "app", "node_modules");

    await linkAppModules(root, appModules);

    // The app resolves resuxjs to the checkout, not to whatever the repository's own entry pointed at.
    expect(await readlink(path.join(appModules, "resuxjs"))).toBe(root);
    // A real dependency is still linked through by name.
    expect(await readlink(path.join(appModules, "vue"))).toBe(path.join(root, "node_modules", "vue"));
  });

  // The skip is by name, not by whether the entry happens to be broken. These two entries are perfectly good - a real
  // installed package and an npm link - and a skip written as "ignore resuxjs when it dangles" would pass the test above
  // and throw here, because the good entry gets copied and the link to the checkout then hits EEXIST.
  it("ignores a real installed resuxjs directory in the repository's node_modules", async () => {
    const root = await checkout({ vue: "directory", resuxjs: "directory" });
    const appModules = path.join(root, "app", "node_modules");

    await linkAppModules(root, appModules);

    expect(await readlink(path.join(appModules, "resuxjs"))).toBe(root);
  });

  it("ignores an npm-link-style resuxjs symlink to another directory", async () => {
    const root = await checkout({ vue: "directory", resuxjs: "linked-package" });
    const appModules = path.join(root, "app", "node_modules");

    await linkAppModules(root, appModules);

    expect(await readlink(path.join(appModules, "resuxjs"))).toBe(root);
  });

  it("fails with the path and the reason when the link cannot be created, not with a wrong diagnosis", async () => {
    const root = await checkout({ vue: "directory" });
    const appModules = path.join(root, "app", "node_modules");
    // An entry that is already there and is not a symlink cannot be replaced: the link has to fail, and say why.
    await mkdir(path.join(appModules, "resuxjs"), { recursive: true });

    await expect(linkAppModules(root, appModules)).rejects.toThrow(/symlink/);
    await expect(linkAppModules(root, appModules)).rejects.toThrow(path.join(appModules, "resuxjs"));
    await expect(linkAppModules(root, appModules)).rejects.toThrow(/EEXIST/);
    // The old message sent the reader to a command that cannot fix this.
    await expect(linkAppModules(root, appModules)).rejects.not.toThrow(/npm install/);
  });
});
