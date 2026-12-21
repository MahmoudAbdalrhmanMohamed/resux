import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";
import ts from "typescript";
import { pathExists, readJsonRecord } from "./common.js";

/**
 * Code-unit order, written out instead of left implicit. The default array sort compares strings by code unit too, so
 * this preserves every current ordering exactly; it is explicit so the intent sits in the code, and it is not
 * `localeCompare`, because that would make generated output and cache keys depend on the host's ICU data.
 */
const compareStrings = (a: string, b: string): number => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

interface PackageRecord extends Record<string, unknown> {
  name?: unknown;
  dependencies?: unknown;
  optionalDependencies?: unknown;
  peerDependencies?: unknown;
  peerDependenciesMeta?: unknown;
}

const nodeBuiltins = new Set(
  builtinModules.flatMap((name) => [
    name,
    name.startsWith("node:") ? name.slice(5) : `node:${name}`,
  ]),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function runtimeDependencyNames(value: unknown): string[] {
  if (!isRecord(value)) {
    return [];
  }
  return Object.keys(value).filter((name) => name.trim().length > 0);
}

function dependencyTargetPath(runtimeRoot: string, packageName: string): string {
  return path.join(runtimeRoot, "node_modules", ...packageName.split("/"));
}

function packageNameFromSpecifier(specifier: string): string | null {
  if (
    !specifier
    || specifier.startsWith(".")
    || specifier.startsWith("/")
    || specifier.startsWith("#")
    || specifier.startsWith("data:")
    || specifier.startsWith("file:")
    || nodeBuiltins.has(specifier)
  ) {
    return null;
  }

  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return scope && name ? `${scope}/${name}` : null;
  }

  const packageName = specifier.split("/")[0] ?? "";
  return packageName && !nodeBuiltins.has(packageName) ? packageName : null;
}

async function walkRuntimeModuleFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkRuntimeModuleFiles(fullPath)));
      continue;
    }
    if (entry.isFile() && /\.(?:mjs|cjs|js)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files;
}

function collectModuleSpecifiers(sourceFile: ts.SourceFile): string[] {
  const specifiers: string[] = [];

  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return specifiers;
}

export async function collectServerRuntimeDependencyNames(
  serverRoot: string,
): Promise<string[]> {
  if (!(await pathExists(serverRoot))) {
    return [];
  }

  const dependencyNames = new Set<string>();

  for (const file of await walkRuntimeModuleFiles(serverRoot)) {
    // The framework's own copy is already classified where it is copied, by reachability from its runtime entry. Letting
    // it vote again here is what shipped typescript: this scan reads every file under the server output, the framework's
    // dist is already inside it, and its CLI and deploy modules import the build toolchain. Ask what the entry reaches,
    // not what a tree imports.
    if (isFrameworkPackageFile(serverRoot, file)) {
      continue;
    }
    const source = await readFile(file, "utf8");
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.JS,
    );

    for (const specifier of collectModuleSpecifiers(sourceFile)) {
      const packageName = packageNameFromSpecifier(specifier);
      if (packageName && packageName !== "resuxjs" && packageName !== "resux") {
        if (process.env.RESUX_PRUNE_DEBUG && packageName === "typescript") console.error("[prune-debug] typescript imported by", file);
        dependencyNames.add(packageName);
      }
    }
  }

  return [...dependencyNames].sort(compareStrings);
}

/**
 * A file inside the framework package copied *under this scan root*, whose dependencies were classified when it was
 * copied. Keyed on the root rather than on a path fragment: the same function scans the framework's own dist when the
 * framework runtime is packaged, and a fragment test would skip every file there and drop Vue from the artifact.
 */
function isFrameworkPackageFile(serverRoot: string, file: string): boolean {
  for (const name of ["resuxjs", "resux"]) {
    const packageRoot = path.join(serverRoot, "node_modules", name);
    const relative = path.relative(packageRoot, file);
    if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      return true;
    }
  }
  return false;
}

/** The specifiers a module loads lazily, through `import("...")` with a literal argument. */
function collectLazyModuleSpecifiers(sourceFile: ts.SourceFile): string[] {
  const specifiers: string[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return specifiers;
}

function collectStaticModuleSpecifiers(sourceFile: ts.SourceFile): string[] {
  const specifiers: string[] = [];

  function visit(node: ts.Node): void {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return specifiers;
}

async function findPackageRootForFile(file: string): Promise<string | null> {
  let current = path.dirname(file);

  while (true) {
    if (await pathExists(path.join(current, "package.json"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

async function resolveRelativeModuleFile(
  fromDirectory: string,
  specifier: string,
): Promise<string | null> {
  const base = path.resolve(fromDirectory, specifier);
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, path.join(base, "index.js")]) {
    if (!(await pathExists(candidate))) {
      continue;
    }
    const stats = await stat(candidate).catch(() => null);
    if (stats?.isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * Collects the packages one entry module reaches through its imports.
 *
 * Deployment packaging uses this to copy the framework's own request-time dependencies: the runtime entry
 * imports "h3", whose package dependencies (uncrypto, radix3, ...) come with it through
 * copyRuntimeDependencyTree. Relative imports are followed inside the package, and that includes lazy ones: the
 * framework's own modules are not build-time libraries, and enforce.ts reaches the halal scanner through
 * `await import("./scanner/scanBuiltOutput.js")`, which imports typescript statically. Skipping lazy edges shipped
 * 1.16.2 without typescript and every route of a deployed app answered 500 with ERR_MODULE_NOT_FOUND. A lazy import
 * of a bare package is still not followed - those are the build-time libraries this walk keeps out of a function.
 */
export async function collectRuntimeEntryDependencyNames(
  entryFile: string,
): Promise<string[]> {
  const packageRoot = await findPackageRootForFile(entryFile);
  if (!packageRoot || !(await pathExists(entryFile))) {
    return [];
  }

  const dependencyNames = new Set<string>();
  const seen = new Set<string>();
  const pending = [entryFile];

  while (pending.length > 0 && seen.size < 5000) {
    const file = pending.shift();
    if (!file || seen.has(file)) {
      continue;
    }
    seen.add(file);

    const { packages, relative } = await readStaticSpecifierTargets(file);
    for (const packageName of packages) {
      dependencyNames.add(packageName);
    }
    for (const specifier of relative) {
      const resolved = await resolveRelativeModuleFile(path.dirname(file), specifier);
      if (resolved?.startsWith(packageRoot)) {
        pending.push(resolved);
      }
    }
  }

  return [...dependencyNames].sort(comparePackageNames);
}

async function readStaticSpecifierTargets(
  file: string,
): Promise<{ packages: string[]; relative: string[] }> {
  const source = await readFile(file, "utf8").catch(() => null);
  if (source === null) {
    return { packages: [], relative: [] };
  }
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );

  const packages: string[] = [];
  const relative: string[] = [];
  for (const specifier of collectStaticModuleSpecifiers(sourceFile)) {
    if (specifier.startsWith(".")) {
      relative.push(specifier);
      continue;
    }
    const packageName = packageNameFromSpecifier(specifier);
    if (packageName && packageName !== "resuxjs" && packageName !== "resux") {
      packages.push(packageName);
    }
  }
  // Lazy edges inside the package only. A lazy import of a bare package is a build-time library the artifact must not
  // carry; a lazy import of the framework's own module is the framework's request-time code, however it is reached.
  for (const specifier of collectLazyModuleSpecifiers(sourceFile)) {
    if (specifier.startsWith(".")) {
      relative.push(specifier);
    }
  }
  return { packages, relative };
}

function resolveResuxPackageRequire(
  appRequire: ReturnType<typeof createRequire>,
): ReturnType<typeof createRequire> | null {
  for (const packageName of ["resuxjs", "resux"]) {
    try {
      return createRequire(appRequire.resolve(packageName));
    } catch {
      try {
        return createRequire(appRequire.resolve(`${packageName}/package.json`));
      } catch {
        // Keep trying known package names.
      }
    }
  }
  return null;
}

function formatResolutionError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function findPackageJsonFromEntry(
  dependency: string,
  entryPath: string,
): Promise<string | null> {
  let currentDirectory = path.dirname(entryPath);

  while (true) {
    const candidate = path.join(currentDirectory, "package.json");
    const packageJson = (await readJsonRecord(candidate)) as PackageRecord | null;
    if (packageJson?.name === dependency) {
      return candidate;
    }

    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      return null;
    }
    currentDirectory = parentDirectory;
  }
}

async function findPackageJsonFromSearchPaths(
  dependency: string,
  resolver: ReturnType<typeof createRequire>,
): Promise<string | null> {
  const searchPaths = resolver.resolve.paths(dependency) ?? [];
  for (const nodeModulesRoot of searchPaths) {
    const candidate = path.join(
      nodeModulesRoot,
      ...dependency.split("/"),
      "package.json",
    );
    const packageJson = (await readJsonRecord(candidate)) as PackageRecord | null;
    if (packageJson?.name === dependency) {
      return candidate;
    }
  }
  return null;
}

async function resolveDependencyPackageJsonPath(
  dependency: string,
  resolver: ReturnType<typeof createRequire>,
  resolutionErrors?: string[],
): Promise<string | null> {
  let entryResolutionError: unknown = null;
  try {
    const entryPath = resolver.resolve(dependency);
    const packageJsonPath = await findPackageJsonFromEntry(dependency, entryPath);
    if (packageJsonPath) {
      return packageJsonPath;
    }
    entryResolutionError = new Error(
      `Resolved "${dependency}" to ${entryPath}, but its package root could not be located.`,
    );
  } catch (error) {
    entryResolutionError = error;
  }

  // Native packages such as @img/sharp-linux-x64 intentionally expose only
  // specific subpaths, so neither the package root nor ./package.json is
  // necessarily resolvable through exports. Node still exposes the node_modules
  // lookup roots; inspect those roots directly without bypassing package identity.
  const searchPathPackageJson = await findPackageJsonFromSearchPaths(dependency, resolver);
  if (searchPathPackageJson) {
    return searchPathPackageJson;
  }

  // Preserve compatibility with packages that explicitly export package.json.
  try {
    return resolver.resolve(`${dependency}/package.json`);
  } catch (packageJsonError) {
    resolutionErrors?.push(
      `${formatResolutionError(entryResolutionError)} | ${formatResolutionError(packageJsonError)}`,
    );
    return null;
  }
}

export async function copyRuntimeDependencyTree(
  appRoot: string,
  runtimeRoot: string,
  rootDependency: string,
  consumerLabel: string,
): Promise<void> {
  const appRequire = createRequire(path.join(appRoot, "package.json"));
  const resuxPackageRequire = resolveResuxPackageRequire(appRequire);
  const rootResolvers = [appRequire, ...(resuxPackageRequire ? [resuxPackageRequire] : [])];
  const resolutionErrors: string[] = [];
  let rootDependencyPackageJsonPath: string | null = null;

  for (const resolver of rootResolvers) {
    rootDependencyPackageJsonPath = await resolveDependencyPackageJsonPath(
      rootDependency,
      resolver,
      resolutionErrors,
    );
    if (rootDependencyPackageJsonPath) {
      break;
    }
  }

  if (!rootDependencyPackageJsonPath) {
    throw new Error(
      `${consumerLabel} requires "${rootDependency}" but it could not be resolved from app or framework dependencies. (${resolutionErrors.join(" | ")})`,
    );
  }

  const pending = [{
    dependency: rootDependency,
    packageJsonPath: rootDependencyPackageJsonPath,
  }];
  const copied = new Set<string>();

  while (pending.length > 0) {
    const next = pending.shift();
    if (!next || copied.has(next.dependency)) {
      continue;
    }
    copied.add(next.dependency);

    const sourcePackageJsonPath = next.packageJsonPath;
    const sourcePackageRoot = path.dirname(sourcePackageJsonPath);
    const targetPackageRoot = dependencyTargetPath(runtimeRoot, next.dependency);

    await rm(targetPackageRoot, { recursive: true, force: true });
    await mkdir(path.dirname(targetPackageRoot), { recursive: true });
    await cp(sourcePackageRoot, targetPackageRoot, {
      recursive: true,
      force: true,
      dereference: true,
    });

    const packageJson = (await readJsonRecord(sourcePackageJsonPath)) as PackageRecord | null;
    if (!packageJson) {
      continue;
    }

    const dependencyResolver = createRequire(sourcePackageJsonPath);
    for (const dependency of runtimeDependencyNames(packageJson.dependencies)) {
      const dependencyPackageJsonPath = await resolveDependencyPackageJsonPath(
        dependency,
        dependencyResolver,
      );
      if (!dependencyPackageJsonPath) {
        throw new Error(
          `${consumerLabel} dependency "${next.dependency}" is missing required package "${dependency}".`,
        );
      }
      pending.push({ dependency, packageJsonPath: dependencyPackageJsonPath });
    }

    for (const dependency of runtimeDependencyNames(packageJson.optionalDependencies)) {
      const dependencyPackageJsonPath = await resolveDependencyPackageJsonPath(
        dependency,
        dependencyResolver,
      );
      if (!dependencyPackageJsonPath) {
        continue;
      }
      pending.push({ dependency, packageJsonPath: dependencyPackageJsonPath });
    }

    // Peer dependencies are runtime requirements supplied by the consuming app
    // rather than nested package dependencies. Include installed peers in the
    // serverless closure, but do not fail packaging when an optional/uninstalled
    // peer is intentionally absent. This mirrors Node's runtime resolution model
    // without treating peer declarations as unconditional npm package imports.
    for (const dependency of runtimeDependencyNames(packageJson.peerDependencies)) {
      const dependencyPackageJsonPath = await resolveDependencyPackageJsonPath(
        dependency,
        dependencyResolver,
      );
      if (!dependencyPackageJsonPath) {
        continue;
      }
      pending.push({ dependency, packageJsonPath: dependencyPackageJsonPath });
    }
  }

  const requiredDependencyPath = path.join(
    dependencyTargetPath(runtimeRoot, rootDependency),
    "package.json",
  );
  if (!(await pathExists(requiredDependencyPath))) {
    throw new Error(
      `${consumerLabel} could not prepare "${rootDependency}" for ${runtimeRoot}.`,
    );
  }
}

export async function ensureRuntimeDependencyTrees(
  appRoot: string,
  runtimeRoots: string[],
  rootDependency: string,
  consumerLabel: string,
): Promise<void> {
  for (const runtimeRoot of runtimeRoots) {
    await copyRuntimeDependencyTree(
      appRoot,
      runtimeRoot,
      rootDependency,
      consumerLabel,
    );
  }
}

export async function ensureServerRuntimeDependencyTrees(
  appRoot: string,
  serverRoot: string,
  runtimeRoots: string[],
  consumerLabel: string,
): Promise<string[]> {
  const dependencies = await collectServerRuntimeDependencyNames(serverRoot);
  // And what the framework modules the app's own code imports reach. The scan above skips the framework's files on
  // purpose, so a package only the framework's own code needs - the compiler, behind the halal scanner - was never
  // copied, and an app whose server route imports `resuxjs/halal` shipped an artifact that died on its first request.
  const subpathRoots = [serverRoot, path.join(appRoot, ".resux")];
  for (const root of subpathRoots) {
    if (!(await pathExists(root))) {
      continue;
    }
    for (const subpath of await collectFrameworkSubpathImports(root)) {
      const modulePath = await resolveFrameworkSubpathModule(
        path.join(serverRoot, "node_modules"),
        subpath,
      ) ?? await resolveFrameworkSubpathModuleIn(
        path.join(appRoot, "node_modules", "resuxjs", "dist"),
        subpath,
      );
      if (!modulePath) {
        continue;
      }
      for (const name of await collectRuntimeEntryDependencyNames(modulePath)) {
        if (!dependencies.includes(name)) {
          dependencies.push(name);
        }
      }
    }
  }
  for (const dependency of dependencies) {
    await ensureRuntimeDependencyTrees(
      appRoot,
      runtimeRoots,
      dependency,
      `${consumerLabel} server runtime`,
    );
  }
  return dependencies;
}

/**
 * Removes the packages a runtime root carries but nothing it runs can reach.
 *
 * The bundler copies what the entry's module graph imports, and the framework's own package brings its declared
 * dependencies with it, so a build-time library can arrive in a function that never loads it: typescript rode in every
 * function at 23 MB that way. The question this asks is reachability from the entry, not what some file in the tree
 * imports, which is the question that shipped it.
 *
 * Returns the package names it removed, so a caller can report them and a test can assert on them.
 */
/**
 * Package names, ordered by an explicit English locale. Sonar asks for a comparator that depends on localeCompare rather
 * than on code-unit order, and the locale is named so the order cannot change with the machine the build runs on.
 */
function comparePackageNames(left: string, right: string): number {
  return left.localeCompare(right, "en");
}

export async function pruneUnreachableRuntimeDependencies(options: {
  appRoot: string;
  serverRoot: string;
  entryFiles: string[];
  keep?: Iterable<string>;
}): Promise<string[]> {
  const nodeModules = path.join(options.serverRoot, "node_modules");
  if (!(await pathExists(nodeModules))) {
    return [];
  }

  // The framework's own package is the thing being carried, not a dependency of itself: the tracer skips it, so it has
  // to be kept explicitly or the prune deletes the runtime it was asked to slim.
  const reachable = new Set<string>(["resuxjs", "resux", ...(options.keep ?? [])]);
  for (const entry of options.entryFiles) {
    if (!(await pathExists(entry))) {
      if (process.env.RESUX_PRUNE_DEBUG) console.error("[prune-debug] entry missing", entry);
      continue;
    }
    const names = await collectRuntimeEntryDependencyNames(entry);
    if (process.env.RESUX_PRUNE_DEBUG) console.error("[prune-debug] entry", entry, "->", names.join(","));
    for (const name of names) {
      reachable.add(name);
    }
  }
  // What the app's own server code imports, which the entry graph does not cover.
  for (const name of await collectServerRuntimeDependencyNames(options.serverRoot)) {
    reachable.add(name);
  }
  // And what the framework modules the app itself imports reach. A server route that imports `resuxjs/halal` runs the
  // scanner, the scanner imports typescript, and nothing on the `resuxjs/node` graph says so. These names are held
  // separately because they outrank the build-only list below: the app has stated the dependency by importing the module
  // that needs it, which is a stronger statement than a list about what a typical app uses.
  const appReachedFrameworkDependencies = new Set<string>();
  // The app's own server code is bundled into `.resux/server-bundle`, which is not under the server root the artifact
  // scan walks - and that is where a route that imports `resuxjs/halal` puts the specifier. Both roots are asked.
  const frameworkSubpathRoots = [options.serverRoot, path.join(options.appRoot, ".resux")];
  const frameworkSubpaths = new Set<string>();
  for (const root of frameworkSubpathRoots) {
    if (!(await pathExists(root))) {
      continue;
    }
    for (const subpath of await collectFrameworkSubpathImports(root)) {
      frameworkSubpaths.add(subpath);
    }
  }
  for (const subpath of [...frameworkSubpaths].sort(compareStrings)) {
    const modulePath = await resolveFrameworkSubpathModule(nodeModules, subpath);
    if (!modulePath) {
      continue;
    }
    for (const name of await collectRuntimeEntryDependencyNames(modulePath)) {
      reachable.add(name);
      appReachedFrameworkDependencies.add(name);
    }
  }

  // The app's own dependencies are runtime dependencies by declaration: a function that carries the app must carry the
  // packages its package.json names, whether or not the framework's scan can see the import. They are also kept against
  // the build-only list below: the list is the framework's opinion about what an app needs at run time, and an app that
  // names a package in its own manifest has said otherwise about itself. A package named here is never pruned.
  const appPackageJson = (await readJsonRecord(path.join(options.appRoot, "package.json"))) as PackageRecord | null;
  const appDeclared = new Set<string>(runtimeDependencyNames(appPackageJson?.dependencies));
  for (const name of appDeclared) {
    reachable.add(name);
  }

  // The reachability walk reads a lazy load as a static one: `createRequire(...)("typescript")` is a call, not an
  // import, but the specifier is still in the source. The framework names the libraries it only uses while building,
  // and that list is the second check that keeps them out when the first is too generous.
  const frameworkPackageJson = (await readJsonRecord(
    path.join(nodeModules, "resuxjs", "package.json"),
  )) as PackageRecord | null;
  // The framework's own runtime dependencies, by declaration: what it imports while serving is what it names in its
  // package.json minus the libraries it declares as build-only. Reachability adds to this; it does not replace it,
  // because a scaffold's entry files are not always the real ones.
  for (const name of runtimeDependencyNames(frameworkPackageJson?.dependencies)) {
    reachable.add(name);
  }
  // What is removed is decided by declaration, not by a guess about reachability. The framework names the libraries it
  // only uses while building, and that list wins over the walk: the walk reads a lazy load as a static import, so with
  // the walk deciding, the compiler the framework loads through createRequire would never leave the function. Two
  // things are kept anyway - a package the app names in its own package.json, which is the app's statement about what
  // it needs and outranks ours, and the framework's own package, which is the runtime being carried rather than a
  // dependency of itself. So the rule is "build-only loses, unless the app asked for it by name".
  const buildOnly = readBuildOnlyDependencies(frameworkPackageJson);
  for (const name of [...reachable]) {
    if (buildOnly.has(name) && !appDeclared.has(name) && !appReachedFrameworkDependencies.has(name)) {
      reachable.delete(name);
    }
  }

  const removed: string[] = [];
  for (const entry of await readdir(nodeModules, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) {
      continue;
    }
    const name = entry.name;
    if (name.startsWith(".") || name.startsWith("@")) {
      // A scope is a directory of packages, not a package: judge each one inside it.
      if (name.startsWith("@")) {
        const scopeDir = path.join(nodeModules, name);
        for (const scoped of await readdir(scopeDir, { withFileTypes: true }).catch(() => [])) {
          const scopedName = `${name}/${scoped.name}`;
          if (reachable.has(scopedName) || !buildOnly.has(scopedName)) {
            continue;
          }
          await rm(path.join(scopeDir, scoped.name), { recursive: true, force: true });
          removed.push(scopedName);
        }
      }
      continue;
    }
    if (reachable.has(name) || !buildOnly.has(name)) {
      continue;
    }
    await rm(path.join(nodeModules, name), { recursive: true, force: true });
    removed.push(name);
  }

  const packageJsonPath = path.join(options.serverRoot, "package.json");
  const packageJson = await readJsonRecord(packageJsonPath);
  if (packageJson) {
    for (const field of ["dependencies", "optionalDependencies"]) {
      const value = packageJson[field];
      if (!isRecord(value)) {
        continue;
      }
      for (const name of Object.keys(value)) {
        if (!reachable.has(name)) {
          delete value[name];
        }
      }
    }
    await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
  }

  // A package can arrive with the install and be named by nothing: the copy step brings a tree, the dependency list
  // above drops a name it cannot reach, and the directory stays behind. Deletion used to consider only the framework's
  // build-only list, so such a package was never looked at. The artifact's own statements decide this pass: a package
  // its package.json does not declare and nothing inside it imports is not part of it.
  //
  // The guard: server code can reach a package without an import the walk can see, through a computed require or a
  // specifier built at run time. When any entry graph carries one of those, nothing here can know what it needs, so
  // this pass does not run. A package named as a string literal anywhere in the artifact is kept too, which covers the
  // `require("pkg")` form the walk cannot follow.
  if (!(await appServerCodeHidesDependencies(options.serverRoot))) {
    const artifactPackageJson = (await readJsonRecord(packageJsonPath)) as PackageRecord | null;
    const declaredInArtifact = new Set<string>([
      ...runtimeDependencyNames(artifactPackageJson?.dependencies),
      ...runtimeDependencyNames(artifactPackageJson?.optionalDependencies),
      ...runtimeDependencyNames(artifactPackageJson?.peerDependencies),
    ]);
    const artifactSource = await readArtifactSourceText(options.serverRoot);
    // A package that is kept brings its own dependencies and optional dependencies with it: sharp's platform binary is
    // an optionalDependency named nowhere in the artifact and imported by nothing the walk can see, and deleting it
    // leaves the image transform without a binary at run time. Close the keep set over what the packages it keeps say
    // they need, before anything is deleted, and repeat until it stops growing.
    const installed = await listInstalledPackageNames(nodeModules);
    const keptNames = new Set<string>([...reachable, ...declaredInArtifact]);
    // A package the artifact names as a string is kept because a `require` the walk could not follow may reach it, and
    // it is kept the same way the graph-kept packages are: its own dependencies come with it. Without that, the names
    // the string scan finds are kept while everything they need is deleted - @vue/compiler-ssr stays because the runtime
    // names it, and @vue/compiler-dom, which it requires at load, goes, and the island falls back to the placeholder.
    const namedAsString = new Set<string>();
    for (const name of installed) {
      if (keptNames.has(name)) continue;
      if (artifactSource.includes(`"${name}"`) || artifactSource.includes(`'${name}'`)) {
        namedAsString.add(name);
      }
    }
    if (process.env.RESUX_PRUNE_DEBUG && namedAsString.size > 0) {
      console.error("[prune-debug] kept because the artifact names them:", [...namedAsString].sort(comparePackageNames).join(","));
    }
    const closures = await dependencyClosure(nodeModules, [...keptNames, ...namedAsString]);
    for (const name of closures) {
      keptNames.add(name);
    }
    if (process.env.RESUX_PRUNE_DEBUG && closures.size > 0) {
      console.error("[prune-debug] kept through the closure:", [...closures].sort(comparePackageNames).join(","));
    }
    for (const name of installed) {
      if (keptNames.has(name) || namedAsString.has(name)) continue;
      await rm(path.join(nodeModules, ...name.split("/")), { recursive: true, force: true });
      removed.push(name);
    }
  }

  if (process.env.RESUX_PRUNE_DEBUG) console.error("[prune-debug]", options.serverRoot, "removed:", removed.join(","), "reachable:", [...reachable].sort(comparePackageNames).join(","));
  return removed.sort(comparePackageNames);
}


/**
 * The framework subpaths the app's own server code imports, as `resuxjs/halal` spells them.
 *
 * The runtime entry walk asks what `resuxjs/node` reaches, and that is the right question for the framework's own
 * request path. It is the wrong question for an app that imports the halal API from a server route: the module the app
 * names is not on that entry's graph, so the packages it needs - typescript, through the scanner - never entered the
 * walk, and 1.16.2 shipped an artifact whose first request died with ERR_MODULE_NOT_FOUND. The artifact carries what a
 * request actually reaches, so the app's own imports are part of the question.
 */
export async function collectFrameworkSubpathImports(serverRoot: string): Promise<string[]> {
  const subpaths = new Set<string>();
  for (const file of await walkRuntimeModuleFiles(serverRoot)) {
    if (isFrameworkPackageFile(serverRoot, file)) {
      continue;
    }
    const source = await readFile(file, "utf8").catch(() => null);
    if (source === null) {
      continue;
    }
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    for (const specifier of collectModuleSpecifiers(sourceFile)) {
      const match = /^(?:resuxjs|resux)\/([A-Za-z0-9._/-]+)$/.exec(specifier);
      if (match) {
        subpaths.add(match[1]);
      }
    }
  }
  return [...subpaths].sort(compareStrings);
}


/** The file a framework subpath resolves to inside a given dist root, or null when it ships nothing there. */
export async function resolveFrameworkSubpathModuleIn(distRoot: string, subpath: string): Promise<string | null> {
  for (const candidate of [`${subpath}.js`, `${subpath}/index.js`]) {
    const full = path.join(distRoot, candidate);
    if (await pathExists(full)) {
      return full;
    }
  }
  return null;
}

/** The file a framework subpath resolves to inside the copied package, or null when it ships nothing there. */
export async function resolveFrameworkSubpathModule(nodeModules: string, subpath: string): Promise<string | null> {
  const distRoot = path.join(nodeModules, "resuxjs", "dist");
  for (const candidate of [`${subpath}.js`, `${subpath}/index.js`]) {
    const full = path.join(distRoot, candidate);
    if (await pathExists(full)) {
      return full;
    }
  }
  return null;
}

/**
 * What the packages already kept say they need, followed until it stops growing: dependencies and optionalDependencies
 * of every package in the set, read from the package.json the artifact carries for it. Optional dependencies are the
 * point - a platform binary such as `@img/sharp-linux-x64` is named only there, never by an import.
 */
async function dependencyClosure(nodeModules: string, seed: Iterable<string>): Promise<Set<string>> {
  const closed = new Set<string>();
  let frontier = [...seed];
  const seen = new Set(frontier);
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const name of frontier) {
      const manifest = (await readJsonRecord(path.join(nodeModules, ...name.split("/"), "package.json"))) as PackageRecord | null;
      if (!manifest) continue;
      for (const dependency of [
        ...runtimeDependencyNames(manifest.dependencies),
        ...runtimeDependencyNames(manifest.optionalDependencies),
      ]) {
        if (seen.has(dependency)) continue;
        seen.add(dependency);
        closed.add(dependency);
        next.push(dependency);
      }
    }
    frontier = next;
  }
  return closed;
}

/** Every package directory the artifact carries, scopes expanded to `@scope/name`. */
async function listInstalledPackageNames(nodeModules: string): Promise<string[]> {
  const names: string[] = [];
  for (const entry of await readdir(nodeModules, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@")) {
      for (const scoped of await readdir(path.join(nodeModules, entry.name), { withFileTypes: true }).catch(() => [])) {
        names.push(`${entry.name}/${scoped.name}`);
      }
      continue;
    }
    names.push(entry.name);
  }
  return names;
}

/**
 * The artifact's own JavaScript, joined, so a package name that appears in it as a string literal can be found. This is
 * how `require("pkg")` shows up when the walk could not follow it. Files under node_modules are skipped: every package
 * names itself in there, so reading them would keep everything.
 */
async function readArtifactSourceText(serverRoot: string): Promise<string> {
  const pieces: string[] = [];
  let budget = 64 * 1024 * 1024;
  const pending = [serverRoot];
  while (pending.length > 0 && budget > 0) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") pending.push(file);
        continue;
      }
      if (!/\.(mjs|cjs|js)$/.test(entry.name)) continue;
      const source = await readFile(file, "utf8").catch(() => null);
      if (source === null) continue;
      budget -= source.length;
      pieces.push(source);
    }
  }
  return pieces.join("\n");
}


/**
 * Whether the app's own server code hides a dependency behind a computed require or a specifier built at run time. The
 * framework's own package is not consulted: what it loads that way is not only the compiler - sharp's platform binary
 * arrives the same way, and the Vercel path copies it on purpose - but that graph is the framework's own, and this
 * function is the guard for a user's handler, which is the code nothing here can read.
 */
async function appServerCodeHidesDependencies(serverRoot: string): Promise<boolean> {
  const pending = [serverRoot];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") pending.push(file);
        continue;
      }
      if (!/\.(mjs|cjs|js)$/.test(entry.name)) continue;
      if (await hasOpaqueDynamicImport(file)) return true;
    }
  }
  return false;
}

/** The libraries the framework names as build-only in its own package.json. */
function readBuildOnlyDependencies(packageJson: PackageRecord | null): Set<string> {
  const deploy = packageJson?.deploy;
  if (!isRecord(deploy)) {
    return new Set();
  }
  const declared = (deploy as Record<string, unknown>).buildOnlyDependencies;
  if (!Array.isArray(declared)) {
    return new Set();
  }
  return new Set(declared.filter((entry): entry is string => typeof entry === "string"));
}

/**
 * The framework's `deploy.buildOnlyDependencies` list, which the prune treats as an order to delete.
 *
 * The list says a package is only used while building, and the prune trusts it over the walk. That is right for a
 * compiler the build loads and the request path does not, and wrong for a package the request path loads through a
 * require the walk cannot see: `@vue/compiler-dom` was on this list while `@vue/compiler-ssr` requires it at load, so
 * every app that renders an island on the server lost it, and the island fell back to the placeholder at 200. An entry
 * here is a claim about the request path, and it has to be true of it.
 */
/**
 * Whether a module graph contains a dynamic import whose specifier is not a literal, which the reachability walk cannot
 * follow. `import(name)` and `require(name)` with a computed name are the two forms that hide a dependency.
 */
async function hasOpaqueDynamicImport(entryFile: string): Promise<boolean> {
  const seen = new Set<string>();
  const pending = [entryFile];
  while (pending.length > 0 && seen.size < 2000) {
    const file = pending.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    const source = await readFile(file, "utf8").catch(() => null);
    if (source === null) continue;
    const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
    let opaque = false;
    const visit = (node: ts.Node): void => {
      if (opaque) return;
      if (
        ts.isCallExpression(node)
        && node.arguments.length > 0
        && !ts.isStringLiteral(node.arguments[0]!)
        && !ts.isNoSubstitutionTemplateLiteral(node.arguments[0]!)
        && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      ) {
        opaque = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    if (opaque) return true;
    for (const specifier of collectStaticModuleSpecifiers(sourceFile)) {
      if (!specifier.startsWith(".")) continue;
      const resolved = await resolveRelativeModuleFile(path.dirname(file), specifier);
      if (resolved) pending.push(resolved);
    }
  }
  return false;
}
