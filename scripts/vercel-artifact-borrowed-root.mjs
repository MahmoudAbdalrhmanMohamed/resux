import { existsSync } from "node:fs";
import path from "node:path";

/**
 * The ancestor directory whose `node_modules` would let an isolated copy borrow resolution, or null when there is none.
 *
 * The isolated artifact check copies a built function to a directory of its own and serves it there, because in place
 * Node walks up into the app's `node_modules` and finds a compiler the deploy does not ship - which is how a broken build
 * looked fine. A `node_modules` anywhere above the copy re-opens that hole, so the check refuses to run rather than
 * produce a green it cannot stand behind.
 *
 * The copy's own `node_modules` is not a borrowed root: that is the resolution root the artifact is supposed to have, so
 * `from` itself is skipped.
 *
 * Exported, and kept free of side effects, so a test can drive it with a planted directory instead of trusting the
 * comment. The script turns a non-null result into exit 2.
 */
export function borrowedResolutionRoot(from, hasNodeModules = (directory) => existsSync(path.join(directory, "node_modules"))) {
  const start = path.resolve(from);
  let current = start;
  for (;;) {
    const parent = path.dirname(current);
    if (current !== start && hasNodeModules(current)) {
      return current;
    }
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}
