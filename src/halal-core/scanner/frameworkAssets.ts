/**
 * The files the framework itself generates into a project's public folder: the hashed client runtime entry and the
 * chunks under its `runtime/` directory. They are generated code the project did not write, so a finding in one of them
 * is a review requirement nobody can answer - the developer has nothing to fix and no approval that would mean anything.
 *
 * A real build writes them below `public/__resux/` at some depth (`chunks/runtime-client-<hash>.mjs`,
 * `runtime/runtime-client.<hash>.mjs`), so the check is on the shape of the path below `__resux/`, not on one fixed
 * prefix. Everything else there - module plugin files, island CSS - is the project's and stays app code.
 */
const FRAMEWORK_ASSET_ROOT = "public/__resux/";

export function isFrameworkGeneratedAsset(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  const index = normalized.indexOf(FRAMEWORK_ASSET_ROOT);
  if (index === -1) {
    return false;
  }
  const rest = normalized.slice(index + FRAMEWORK_ASSET_ROOT.length);
  const name = rest.slice(rest.lastIndexOf("/") + 1);
  // The hashed entry, at any depth below `__resux/`.
  if (/^runtime-client[-.]/.test(name)) {
    return true;
  }
  // Its chunks, which the bundler writes into `runtime/`.
  return /(^|\/)runtime\//.test(rest);
}
