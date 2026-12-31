// Which toolchain produced a perf measurement, and whether it is the one package-lock.json pins.
//
// Two checkouts of the same commit can disagree on the client runtime chunk by more than 2 kB when their node_modules
// has drifted from the lock: Vue 3.5.47 against 3.5.48 is 2,107 B raw on 5e43b509, and Vite's minifier is the byte
// driver, so a checkout with a patch-behind Vite and a matching Vue is the case that reports "matches" while measuring
// a different ruler. That is why both packages are compared, and why a lockfile without an entry says it cannot compare
// instead of calling a workspace layout a mismatch: a warning that fires wrongly is a warning people learn to ignore.
import { readFileSync } from "node:fs";
import path from "node:path";

/** Versions of the packages whose bytes this measurement depends on, and the verdict against the lockfile. */
export function readToolchain(root) {
  const installed = (name) => {
    try {
      return JSON.parse(readFileSync(path.join(root, "node_modules", name, "package.json"), "utf8")).version ?? "unknown";
    } catch {
      return "missing";
    }
  };
  const lockPackages = (() => {
    try {
      return JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8")).packages ?? {};
    } catch {
      return {};
    }
  })();
  const locked = (name) => lockPackages[`node_modules/${name}`]?.version ?? "unknown";

  const vue = installed("vue");
  const vite = installed("vite");
  const lockVue = locked("vue");
  const lockVite = locked("vite");
  const unknown = [["vue", lockVue], ["vite", lockVite]].filter(([, version]) => version === "unknown").map(([name]) => name);
  const differences = [];
  if (unknown.length === 0) {
    if (vue !== lockVue) differences.push(`Vue ${vue} vs ${lockVue} in the lock`);
    if (vite !== lockVite) differences.push(`Vite ${vite} vs ${lockVite} in the lock`);
  }
  const status = unknown.length > 0 ? "cannot-compare" : differences.length > 0 ? "differs" : "matches";
  return { vue, vite, lockVue, lockVite, status, differences, unknown };
}

/** The verdict as the report row prints it, naming whichever package differs. */
export function toolchainVerdict(toolchain) {
  if (toolchain.status === "matches") return "matches package-lock.json";
  if (toolchain.status === "cannot-compare") {
    return `cannot compare: package-lock.json has no ${toolchain.unknown.join(" or ")} entry`;
  }
  return `DIFFERS from package-lock.json: ${toolchain.differences.join("; ")}`;
}

/** The one line to stderr when the checkout is measuring a different ruler than CI's npm ci, or null when it is not. */
export function toolchainWarning(toolchain) {
  if (toolchain.status !== "differs") return null;
  return `[perf] this checkout is not the locked toolchain (${toolchain.differences.join("; ")}): these figures were measured`
    + " on a different ruler than CI's npm ci, so a failure below may be the checkout rather than the code."
    + " Run npm ci and measure again before reporting a budget overrun.";
}
