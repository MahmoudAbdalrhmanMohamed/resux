// The two facts a recut has to establish before it is allowed to push: that the branch only touched the two files a
// bump owns, and that regenerating the lock changed the bump and nothing else.
//
// These live here rather than in the script so they can be tested without a git remote or a registry: scripts/deps-recut.mjs
// is the only caller, and the answers it needs are both comparisons over plain data.

const BUMP_FILES = new Set(["package.json", "package-lock.json"]);

/**
 * The branch name reaches git as an argument and as a ref, so it is held to the shape a branch can have before anything
 * runs: no leading dash (which git would read as an option), no `..`, no whitespace, no shell metacharacters.
 */
export function isRecutBranchName(name) {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) && !name.includes("..");
}

/**
 * A Dependabot branch should only carry the two files a bump owns. Anything else means the branch is not the shape this
 * script knows how to recut, so it says which files stopped it rather than dropping them on the floor.
 */
export function nonBumpFiles(changedFiles) {
  return changedFiles.filter((file) => !BUMP_FILES.has(file));
}

/**
 * What regenerating the lock changed, as name/from/to rows plus the packages that appeared or disappeared.
 *
 * The point is to see the bump and nothing else: a recut that moves unrelated packages is the failure this script
 * exists to avoid, so the summary is printed before the push and is the thing a reader checks.
 */
export function summariseLockChanges(before, after) {
  const previous = before?.packages ?? {};
  const next = after?.packages ?? {};
  const names = new Set([...Object.keys(previous), ...Object.keys(next)]);
  const changed = [];
  const added = [];
  const removed = [];
  for (const name of names) {
    const from = previous[name]?.version;
    const to = next[name]?.version;
    if (from === to) {
      continue;
    }
    if (from === undefined) {
      added.push({ name, to });
    } else if (to === undefined) {
      removed.push({ name, from });
    } else {
      changed.push({ name, from, to });
    }
  }
  const byName = (left, right) => left.name.localeCompare(right.name);
  return { changed: changed.toSorted(byName), added: added.toSorted(byName), removed: removed.toSorted(byName) };
}

export function isEmptySummary(summary) {
  return summary.changed.length === 0 && summary.added.length === 0 && summary.removed.length === 0;
}

/** A one-line-per-entry rendering, used for the plan the script prints before it touches the remote. */
export function formatLockChanges(summary) {
  const lines = [];
  for (const row of summary.changed) {
    lines.push(`  changed ${row.name} ${row.from} -> ${row.to}`);
  }
  for (const row of summary.added) {
    lines.push(`  added   ${row.name} ${row.to}`);
  }
  for (const row of summary.removed) {
    lines.push(`  removed ${row.name} ${row.from}`);
  }
  return lines.length ? lines.join("\n") : "  (no change)";
}
