/**
 * The files the framework itself generates into a project's public folder: the hashed client runtime entry and the
 * chunks under its `runtime/` directory. They are generated code the project did not write, so a finding in one of them
 * is a review requirement nobody can answer - the developer has nothing to fix and no approval that would mean anything.
 *
 * A real build writes them below `__resux/` at some depth (`chunks/runtime-client-<hash>.mjs`,
 * `runtime/runtime-client.<hash>.mjs`), so the check is on the shape of the path below `__resux/`, not on one fixed
 * prefix. The directory above it belongs to the deploy target, not to the framework: a public-folder build writes
 * `public/__resux/`, a vercel build copies the same files to `.vercel/output/static/__resux/`, and a netlify build to
 * `dist/__resux/`. Keying on `public/` made the recogniser blind on both providers, which is exactly where a review
 * finding is least answerable. Everything else there - module plugin files, island CSS - is the project's and stays
 * app code.
 */
const FRAMEWORK_ASSET_SEGMENT = "__resux/";

export function isFrameworkGeneratedAsset(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  const index = normalized.lastIndexOf(FRAMEWORK_ASSET_SEGMENT);
  if (index === -1) {
    return false;
  }
  const rest = normalized.slice(index + FRAMEWORK_ASSET_SEGMENT.length);
  const name = rest.slice(rest.lastIndexOf("/") + 1);
  // The hashed entry, at any depth below `__resux/`.
  if (/^runtime-client[-.]/.test(name)) {
    return true;
  }
  // Its chunks, which the bundler writes into `runtime/`.
  return /(^|\/)runtime\//.test(rest);
}
