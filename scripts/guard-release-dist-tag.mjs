#!/usr/bin/env node
// Refuses to move a release dist-tag to a version older than the one it already points at.
//
// The publish job points the release tag at the version it released. A run that published nothing - a re-run, or a
// dispatch from a ref whose package.json is an older version - would otherwise point the tag at that older version,
// silently, in a green run, and every `npm i resuxjs` after it would install something older than what shipped. The
// step that moves the tag is guarded so it only runs in the run that published the version; this is the second guard,
// for the case that condition cannot see: a release that landed while this run was waiting on the registry.
//
// The tag is read by the caller, not here, so the comparison can be exercised without the network.
//
// Usage: node scripts/guard-release-dist-tag.mjs --tag latest --version 1.15.1 \
//          --name resuxjs --current 1.15.0 [--create-name create-resuxjs --create-current 1.15.0]
//
// Exit 0 when the tag may move, 1 when moving it would lower the tag, 2 on a usage error.
import { pathToFileURL } from "node:url";

/**
 * Semver precedence for the shapes this repository publishes: `major.minor.patch` with an optional prerelease.
 * Returns -1, 0 or 1. Build metadata is not compared, as semver says.
 */
export function compareVersions(a, b) {
  const parse = (value) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value).trim());
    if (!match) {
      throw new Error(`"${value}" is not a version this can compare`);
    }
    return {
      core: [Number(match[1]), Number(match[2]), Number(match[3])],
      pre: match[4] ? match[4].split(".") : [],
    };
  };
  const left = parse(a);
  const right = parse(b);
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) {
      return left.core[index] < right.core[index] ? -1 : 1;
    }
  }
  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  // A prerelease sorts below the release it leads to: 1.15.1-next.1 < 1.15.1.
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;
  const length = Math.max(left.pre.length, right.pre.length);
  for (let index = 0; index < length; index += 1) {
    const l = left.pre[index];
    const r = right.pre[index];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const lNumeric = /^\d+$/.test(l);
    const rNumeric = /^\d+$/.test(r);
    if (lNumeric && rNumeric) {
      const li = Number(l);
      const ri = Number(r);
      if (li !== ri) return li < ri ? -1 : 1;
      continue;
    }
    // Numeric identifiers always have lower precedence than alphanumeric ones.
    if (lNumeric) return -1;
    if (rNumeric) return 1;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * Decides whether each package's tag may move to `version`. `entries` is [{ name, current }], where `current` is the
 * version the tag points at today, or an empty string when the tag points at nothing yet.
 */
export function checkTagMove({ tag, version, entries }) {
  const lines = [];
  const refusals = [];
  for (const entry of entries) {
    const { name, current } = entry;
    if (typeof current !== "string") {
      // An unread tag is not the same as an absent one: treating a failed read as "nothing there" is how a guard
      // waves through the case it exists for.
      throw new Error(`the current value of ${tag} for ${name} was not read`);
    }
    const trimmed = current.trim();
    if (trimmed === "") {
      lines.push(`${name}: ${tag} points at nothing yet, so ${version} may take it`);
      continue;
    }
    const order = compareVersions(trimmed, version);
    if (order > 0) {
      refusals.push(`${name}: ${tag} points at ${trimmed}, which is newer than ${version}`);
    } else if (order === 0) {
      lines.push(`${name}: ${tag} already points at ${version}`);
    } else {
      lines.push(`${name}: ${tag} points at ${trimmed}, so ${version} may take it`);
    }
  }
  return { ok: refusals.length === 0, lines, refusals };
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) continue;
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) continue;
    options[arg.slice(2)] = value;
    index += 1;
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const tag = args.tag ?? process.env.DIST_TAG;
  const version = args.version ?? process.env.PACKAGE_VERSION;
  const name = args.name ?? process.env.PACKAGE_NAME;
  const createName = args["create-name"] ?? process.env.CREATE_PACKAGE_NAME;
  const current = args.current ?? process.env.CURRENT_FRAMEWORK_VERSION;
  const createCurrent = args["create-current"] ?? process.env.CURRENT_CREATE_VERSION;
  if (!tag || !version || !name || current === undefined) {
    console.error("[guard-release-dist-tag] --tag, --version, --name and --current are required.");
    process.exit(2);
  }
  if (createName && createCurrent === undefined) {
    console.error("[guard-release-dist-tag] --create-name was given without --create-current.");
    process.exit(2);
  }
  const entries = [{ name, current }];
  if (createName) {
    entries.push({ name: createName, current: createCurrent });
  }
  let result;
  try {
    result = checkTagMove({ tag, version, entries });
  } catch (error) {
    console.error(`[guard-release-dist-tag] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  for (const line of result.lines) {
    console.log(`[guard-release-dist-tag] ${line}`);
  }
  if (!result.ok) {
    for (const refusal of result.refusals) {
      console.error(`[guard-release-dist-tag] refusing to move ${tag}: ${refusal}`);
    }
    console.error(`[guard-release-dist-tag] ${tag} is left where it is. A run that did not publish ${version} must not repoint it.`);
    process.exit(1);
  }
  console.log(`[guard-release-dist-tag] ${tag} may move to ${version}.`);
}
