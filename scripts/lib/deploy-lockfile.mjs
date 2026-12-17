import path from "node:path";

// The deploy-target check used to install its fixture app with `npm install`, which resolves every range in the
// framework's own package.json against the live registry on every run. That is the same exposure that reddened every
// template job on 2026-12-17, and this check runs on every push, so a package published mid-run could redden the
// deployment jobs for a reason unrelated to the change under test. The fixture installs from a committed lockfile
// instead, so the run installs the tree that was pinned rather than whatever the registry answers that morning.
//
// The framework itself is deliberately absent from the lockfile: a `file:` entry would carry an integrity hash computed
// from that build, so it would churn on every framework change and arrive as a lockfile diff nobody can review. It is
// unpacked from the tarball `npm pack` writes instead (scripts/lib/install-packed-framework.mjs), which is also the
// shape this check needs - a real directory rather than a symlink, because Vercel's file tracer stops at a symlink.
//
// The framework's declared dependencies are in the fixture at the ranges it declares, so the tree stays reachable: npm
// prunes a lockfile node that nothing in package.json reaches, and npm 11 in CI installed 28 packages from a 446-package
// lockfile before `resux prepare` failed on a missing `h3`.

export function deployLockfilePath(repoRoot) {
  return path.join(repoRoot, "tests", "fixtures", "deploy-lockfile", "package-lock.json");
}

/**
 * The package.json the lockfile is installed from.
 *
 * Unlike the template fixtures this declares the framework's dependencies in `dependencies` rather than in
 * `devDependencies`, because the fixture is a deployed application: what it installs is what a deployment ships, and a
 * lockfile records the two sections separately.
 */
export function deployInstallPackageJson(frameworkManifest) {
  return {
    name: "resux-deploy-fixture",
    private: true,
    type: "module",
    dependencies: { ...(frameworkManifest.dependencies ?? {}) },
  };
}

/** npm writes the lockfile's root dependencies sorted, so compare them that way rather than in declaration order. */
export function canonicalDependencies(dependencies) {
  return Object.fromEntries(Object.entries(dependencies ?? {}).sort(([left], [right]) => left.localeCompare(right)));
}

/**
 * A lockfile pins the versions its set resolved to, so it has to describe the package.json it is installed from. When a
 * range in the framework's package.json changes and the fixture is not regenerated, `npm ci` would fail with "can only
 * install packages when your package.json and package-lock.json are in sync", which names neither the fixture nor the
 * command that fixes it. This says both, before anything is installed.
 */
export function assertDeployLockfileMatches(lockfile, installTime, lockfilePath) {
  const relative = path.relative(process.cwd(), lockfilePath);
  const root = lockfile.packages?.[""] ?? {};
  const pinned = canonicalDependencies(root.dependencies);
  const declared = canonicalDependencies(installTime.dependencies);
  if (JSON.stringify(pinned) !== JSON.stringify(declared)) {
    throw new Error(
      `The deploy lockfile (${relative}) pins ${JSON.stringify(pinned)}, but the framework now declares ` +
        `${JSON.stringify(declared)}. Run \`npm run update:deploy-lockfile\`.`,
    );
  }
  if (lockfile.packages?.["node_modules/resuxjs"]) {
    throw new Error(
      `The deploy lockfile (${relative}) carries a framework entry. The framework stays out of the lockfile and is ` +
        "unpacked from the packed tarball instead, so its integrity hash cannot churn on every build.",
    );
  }
  const missing = Object.keys(declared).filter((name) => !lockfile.packages?.[`node_modules/${name}`]);
  if (missing.length) {
    throw new Error(
      `The deploy lockfile (${relative}) has no resolved entry for ${missing.join(", ")}, so npm ci would install an ` +
        "incomplete tree. Run `npm run update:deploy-lockfile`.",
    );
  }
}
