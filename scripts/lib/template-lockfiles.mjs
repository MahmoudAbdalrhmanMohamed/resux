import path from "node:path";

// The templates do not each need their own lockfile: eight scaffolds carry four dependency sets between them, and the
// set is what a lockfile pins. This table says which template stands for which set, and the generator writes one
// fixture per set.
export const TEMPLATE_LOCKFILES = {
  minimal: "base",
  default: "vitest",
  full: "vitest-tailwind",
  i18n: "base",
  pwa: "base",
  media: "base",
  "package-compatibility": "base",
  dashboard: "tailwind",
};

// The template whose scaffold is the source of each set's package.json.
export const LOCKFILE_REPRESENTATIVES = {
  base: "minimal",
  vitest: "default",
  "vitest-tailwind": "full",
  tailwind: "dashboard",
};

export function templateLockfilePath(repoRoot, template) {
  const set = TEMPLATE_LOCKFILES[template];
  if (!set) {
    throw new Error(`No template lockfile set for "${template}". Add it to TEMPLATE_LOCKFILES.`);
  }
  return path.join(repoRoot, "tests", "fixtures", "template-lockfiles", set, "package-lock.json");
}

/**
 * The package.json the lockfile is installed from.
 *
 * The framework is not in the lockfile (its `file:` entry would carry an integrity hash that changes on every framework
 * build), and npm prunes a lockfile node that nothing in package.json reaches - npm 11 in CI installed 28 packages for a
 * lockfile holding 446, and `resux prepare` then failed on a missing `h3`. So the framework's own declared dependencies
 * are declared here instead, at the ranges the framework declares: that keeps the whole tree reachable and pinned, and
 * it changes nothing about the scaffold, whose package.json is restored after the install.
 *
 * A name both declare is a range that has to be reconciled by hand, so say so rather than silently picking one.
 */
export function installTimePackageJson({ scaffolded, frameworkManifest }) {
  const dependencies = { ...scaffolded.dependencies };
  delete dependencies.resuxjs;

  const devDependencies = { ...scaffolded.devDependencies };
  const conflicts = [];
  for (const [name, range] of Object.entries(frameworkManifest.dependencies ?? {})) {
    if (name in devDependencies) {
      if (devDependencies[name] !== range) {
        conflicts.push(`${name}: the scaffold declares ${devDependencies[name]}, the framework declares ${range}`);
      }
      continue;
    }
    devDependencies[name] = range;
  }
  if (conflicts.length) {
    throw new Error(
      `This template fixture cannot express both ranges in one package.json:\n  ${conflicts.join("\n  ")}\n` +
        "Reconcile them, or teach installTimePackageJson how to install the framework's copy separately.",
    );
  }

  const scripts = { ...scaffolded.scripts };
  delete scripts.prepare;
  return { ...scaffolded, dependencies, devDependencies, scripts };
}

/** npm writes the lockfile's root dependencies sorted, so compare them that way rather than in declaration order. */
export function canonicalDependencies(dependencies) {
  return Object.fromEntries(Object.entries(dependencies ?? {}).sort(([left], [right]) => left.localeCompare(right)));
}
