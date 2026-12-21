import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pruneUnreachableRuntimeDependencies } from "../src/deploy/runtime-dependencies.js";

// What a deployed function carries is decided by declaration: the framework names the libraries it only uses while
// building, and that list is what a function drops. Two packages are kept anyway - the framework's own runtime, which is
// the thing being carried, and anything the app names in its own package.json. The second is the app's statement about
// what it needs, and it outranks the framework's opinion about what an app needs at run time: a prune that ignored it
// would break an app that depends on a library the framework happens to treat as build-only.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

interface Fixture {
  appRoot: string;
  serverRoot: string;
  entry: string;
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function fixture(appDependencies: Record<string, string>): Promise<Fixture> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-prune-"));
  roots.push(appRoot);
  const serverRoot = path.join(appRoot, ".output", "server");
  const nodeModules = path.join(serverRoot, "node_modules");
  await writeJson(path.join(appRoot, "package.json"), { name: "app", dependencies: appDependencies });
  await writeJson(path.join(serverRoot, "package.json"), {
    name: "server",
    dependencies: { resuxjs: "1.0.0", typescript: "5.0.0", "app-builder": "1.0.0", "some-lib": "1.0.0" },
  });
  const entry = path.join(serverRoot, "index.mjs");
  await writeFile(entry, "export const start = () => 1;\n", "utf8");
  await writeJson(path.join(nodeModules, "resuxjs", "package.json"), {
    name: "resuxjs",
    version: "1.0.0",
    dependencies: { typescript: "^5.0.0", "some-lib": "^1.0.0" },
    deploy: { buildOnlyDependencies: ["typescript", "app-builder"] },
  });
  for (const name of ["typescript", "app-builder", "some-lib"]) {
    await writeJson(path.join(nodeModules, name, "package.json"), { name, version: "1.0.0" });
  }
  return { appRoot, serverRoot, entry };
}

async function exists(target: string): Promise<boolean> {
  try {
    await readFile(target);
    return true;
  } catch {
    return false;
  }
}

describe("the runtime dependency prune", () => {
  it("drops a build-only package the app does not name, and keeps one it does", async () => {
    const { appRoot, serverRoot, entry } = await fixture({ "app-builder": "1.0.0" });
    const removed = await pruneUnreachableRuntimeDependencies({
      appRoot,
      serverRoot,
      entryFiles: [entry],
    });
    // The compiler is the case that proves the rule: the framework reaches it through a lazy load, so a walk that
    // decided would keep it, and the function would carry it again.
    expect(removed).toContain("typescript");
    expect(removed).not.toContain("app-builder");
    expect(await exists(path.join(serverRoot, "node_modules", "typescript", "package.json"))).toBe(false);
    expect(await exists(path.join(serverRoot, "node_modules", "app-builder", "package.json"))).toBe(true);
    const serverPackage = JSON.parse(await readFile(path.join(serverRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    expect(serverPackage.dependencies?.["app-builder"]).toBe("1.0.0");
    expect(serverPackage.dependencies?.typescript).toBeUndefined();
  });

  it("drops the same package when the app does not name it", async () => {
    const { appRoot, serverRoot, entry } = await fixture({});
    const removed = await pruneUnreachableRuntimeDependencies({
      appRoot,
      serverRoot,
      entryFiles: [entry],
    });
    expect(removed).toContain("typescript");
    expect(removed).toContain("app-builder");
    expect(await exists(path.join(serverRoot, "node_modules", "app-builder", "package.json"))).toBe(false);
  });

  it("keeps a package the framework serves from, whether or not it is in the build-only list", async () => {
    const { appRoot, serverRoot, entry } = await fixture({});
    const removed = await pruneUnreachableRuntimeDependencies({ appRoot, serverRoot, entryFiles: [entry] });
    expect(removed).not.toContain("some-lib");
    expect(removed).not.toContain("resuxjs");
    expect(await exists(path.join(serverRoot, "node_modules", "some-lib", "package.json"))).toBe(true);
  });

  // The defect these three cover: deletion used to consider only the framework's build-only list, so a package that
  // arrived with the install and was named by nothing was never looked at. It stayed in the artifact, and the artifact's
  // dependency list did not even mention it.
  it("removes a package the artifact neither declares nor imports", async () => {
    const { appRoot, serverRoot, entry } = await fixture({});
    await writeJson(path.join(serverRoot, "node_modules", "stray", "package.json"), { name: "stray", version: "1.0.0" });
    const removed = await pruneUnreachableRuntimeDependencies({ appRoot, serverRoot, entryFiles: [entry] });
    expect(removed).toContain("stray");
    expect(await exists(path.join(serverRoot, "node_modules", "stray", "package.json"))).toBe(false);
  });

  it("keeps a package the artifact names as a string, which a require can reach", async () => {
    const { appRoot, serverRoot, entry } = await fixture({});
    await writeJson(path.join(serverRoot, "node_modules", "stray", "package.json"), { name: "stray", version: "1.0.0" });
    // Not an import and not a declaration: a name the server builds at run time. The walk cannot follow it, so the
    // package has to survive on the strength of its name appearing in the artifact.
    await writeFile(entry, "export const start = () => 1;\nexport const pluginName = \"stray\";\n", "utf8");
    const removed = await pruneUnreachableRuntimeDependencies({ appRoot, serverRoot, entryFiles: [entry] });
    expect(removed).not.toContain("stray");
    expect(await exists(path.join(serverRoot, "node_modules", "stray", "package.json"))).toBe(true);
  });

  it("leaves every undeclared package alone when the entry graph hides what it needs", async () => {
    const { appRoot, serverRoot, entry } = await fixture({});
    await writeJson(path.join(serverRoot, "node_modules", "stray", "package.json"), { name: "stray", version: "1.0.0" });
    // A computed require: nothing in the artifact says which package this loads, so the second pass cannot know either.
    await writeFile(
      entry,
      "export const start = () => 1;\nexport const load = (name) => require(name);\n",
      "utf8",
    );
    const removed = await pruneUnreachableRuntimeDependencies({ appRoot, serverRoot, entryFiles: [entry] });
    expect(removed).not.toContain("stray");
    expect(await exists(path.join(serverRoot, "node_modules", "stray", "package.json"))).toBe(true);
  });
});
