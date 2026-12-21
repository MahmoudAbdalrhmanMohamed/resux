import { cp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathExists, readJsonRecord } from "./common.js";
import {
  collectRuntimeEntryDependencyNames,
  collectFrameworkSubpathImports,
  resolveFrameworkSubpathModuleIn,
  collectServerRuntimeDependencyNames,
  ensureRuntimeDependencyTrees,
} from "./runtime-dependencies.js";

interface PackageRecord extends Record<string, unknown> {
  name?: unknown;
}

async function findPackageJsonFromEntry(
  packageName: string,
  entryPath: string,
): Promise<string | null> {
  let currentDirectory = path.dirname(entryPath);

  while (true) {
    const candidate = path.join(currentDirectory, "package.json");
    const packageJson = (await readJsonRecord(candidate)) as PackageRecord | null;
    if (packageJson?.name === packageName) {
      return candidate;
    }

    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      return null;
    }
    currentDirectory = parentDirectory;
  }
}

async function resolvePackageJsonPath(
  appRoot: string,
  packageName: string,
): Promise<string> {
  const resolver = createRequire(path.join(appRoot, "package.json"));

  try {
    return resolver.resolve(`${packageName}/package.json`);
  } catch {
    const entryPath = resolver.resolve(packageName);
    const packageJsonPath = await findPackageJsonFromEntry(packageName, entryPath);
    if (packageJsonPath) {
      return packageJsonPath;
    }
    throw new Error(
      `Resux deployment could resolve "${packageName}" to ${entryPath}, but could not locate its package root.`,
    );
  }
}

export async function ensureResuxFrameworkRuntime(
  appRoot: string,
  runtimeRoots: string[],
): Promise<void> {
  if (!runtimeRoots.length) {
    return;
  }

  const packageJsonPath = await resolvePackageJsonPath(appRoot, "resuxjs");
  const packageRoot = path.dirname(packageJsonPath);
  const distRoot = path.join(packageRoot, "dist");
  if (!(await pathExists(distRoot))) {
    throw new Error(
      `Resux deployment resolved resuxjs at ${packageRoot}, but its dist runtime is missing.`,
    );
  }

  // The runtime entry is what every page module imports, so the packages it reaches through static imports are
  // the framework's request-time dependencies. The dist-wide scan stays as well: it is what keeps the Vue runtime
  // that the packaged components import, and the allowlist below is what keeps build-time libraries out.
  const runtimeEntryPath = path.join(distRoot, "runtime", "index.js");
  const distDependencyNames = await collectServerRuntimeDependencyNames(distRoot);
  const reachableDependencies = (await pathExists(runtimeEntryPath))
    ? await collectRuntimeEntryDependencyNames(runtimeEntryPath)
    : [];
  const buildOnlyDependencies = readBuildOnlyDependencies(
    (await readJsonRecord(packageJsonPath)) as PackageRecord | null,
  );

  // What the framework modules the app itself imports reach. A server route that imports `resuxjs/halal` runs the
  // scanner, the scanner imports typescript, and nothing on the `resuxjs/node` graph says so - so 1.16.2 shipped an
  // artifact whose first request died with ERR_MODULE_NOT_FOUND, and every check in the repo stayed green because the
  // checkout has the compiler. The app's own import is the statement that decides it.
  const appReachedDependencies = new Set<string>();
  for (const subpath of await collectFrameworkSubpathImports(path.join(appRoot, ".resux"))) {
    const modulePath = await resolveFrameworkSubpathModuleIn(distRoot, subpath);
    if (!modulePath) {
      continue;
    }
    for (const name of await collectRuntimeEntryDependencyNames(modulePath)) {
      appReachedDependencies.add(name);
    }
  }

  const frameworkRuntimeDependencies = [...new Set([...distDependencyNames, ...reachableDependencies, ...appReachedDependencies])]
    .filter((dependency) => !buildOnlyDependencies.has(dependency) || appReachedDependencies.has(dependency))
    .sort((left, right) => left.localeCompare(right));

  for (const runtimeRoot of runtimeRoots) {
    const targetRoot = path.join(runtimeRoot, "node_modules", "resuxjs");
    await rm(targetRoot, { recursive: true, force: true });
    await mkdir(targetRoot, { recursive: true });
    await cp(packageJsonPath, path.join(targetRoot, "package.json"), { force: true });
    await cp(distRoot, path.join(targetRoot, "dist"), {
      recursive: true,
      force: true,
      dereference: true,
    });
  }

  for (const dependency of frameworkRuntimeDependencies) {
    await ensureRuntimeDependencyTrees(
      appRoot,
      runtimeRoots,
      dependency,
      `Resux framework runtime "${dependency}"`,
    );
  }
}

// Resux declares the libraries it imports only while building in its own package.json, so the packager can copy
// the runtime's dependency tree without shipping build-time code (font compilers, the bundler, TypeScript,
// image tooling) into every function.
function readBuildOnlyDependencies(packageJson: PackageRecord | null): Set<string> {
  const deploy = packageJson?.deploy;
  if (!deploy || typeof deploy !== "object") {
    return new Set();
  }
  const declared = (deploy as Record<string, unknown>).buildOnlyDependencies;
  if (!Array.isArray(declared)) {
    return new Set();
  }
  return new Set(declared.filter((entry): entry is string => typeof entry === "string"));
}
