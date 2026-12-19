#!/usr/bin/env node
// Refuses to move a release dist-tag to a version older than the one it already points at.
//
// The publish job points the release tag at the version it released. A run that published nothing - a re-run, or a
// dispatch from a ref whose package.json is an older version - would otherwise point the tag at that older version,
// silently, in a green run, and every `npm i resuxjs` after it would install something older than what shipped. The
// guard is the invariant, not the step conditions: it reads the tag, reads whether each package's tarball for this
// version actually serves, and refuses to move anything it cannot prove is both published and forward.
//
// That is what makes the two interrupted shapes safe to retry. A run that published the framework and failed before
// the create package has a tarball for one package and nothing for the other, so the guard refuses and latest stays
// where it was until a retry publishes the rest. A run that published both under staging and died before the tag
// moved has both tarballs serving and a forward move, so the guard allows it and the retry finishes the release.
//
// Usage: node scripts/guard-release-dist-tag.mjs --tag latest --version 1.15.2 \
//          --name resuxjs --current 1.15.1 [--create-name create-resuxjs --create-current 1.15.1] \
//          [--registry https://registry.npmjs.org] [--tarball-status 200] [--create-tarball-status 200]
//
// Exit 0 when the tag may move, 1 when it may not, 2 on a usage error.
import { pathToFileURL } from "node:url";

/**
 * Semver precedence for the shapes this repository publishes: `major.minor.patch` with an optional prerelease.
 * Returns -1, 0 or 1. Build metadata is not compared, as semver says.
 */

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value).trim());
  if (!match) {
    throw new TypeError(`"${value}" is not a version this can compare`);
  }
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".") : [],
  };
}

function compareCore(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) {
      return left[index] < right[index] ? -1 : 1;
    }
  }
  return 0;
}

function compareIdentifier(left, right) {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const leftNumber = Number(left);
    const rightNumber = Number(right);
    if (leftNumber === rightNumber) return 0;
    return leftNumber < rightNumber ? -1 : 1;
  }
  // Numeric identifiers always have lower precedence than alphanumeric ones.
  if (leftNumeric !== rightNumeric) {
    return leftNumeric ? -1 : 1;
  }
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function comparePrerelease(left, right) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    // A shorter prerelease sorts first when every identifier so far matched: 1.15.1-next < 1.15.1-next.1.
    if (index >= left.length) return -1;
    if (index >= right.length) return 1;
    const order = compareIdentifier(left[index], right[index]);
    if (order !== 0) return order;
  }
  return 0;
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const core = compareCore(left.core, right.core);
  if (core !== 0) return core;
  // A prerelease sorts below the release it leads to: 1.15.1-next.1 < 1.15.1.
  if (left.pre.length === 0 && right.pre.length === 0) return 0;
  if (left.pre.length === 0) return 1;
  if (right.pre.length === 0) return -1;
  return comparePrerelease(left.pre, right.pre);
}

export function tarballUrl(registry, name, version) {
  return `${registry.replace(/\/+$/, "")}/${name}/-/${name}-${version}.tgz`;
}

/**
 * Decides whether each package's tag may move to `version`. `entries` is [{ name, current, tarballStatus }], where
 * `current` is the version the tag points at today (an empty string when it points at nothing yet) and `tarballStatus`
 * is the HTTP status the package's tarball for `version` answered.
 */
export function checkTagMove({ tag, version, entries }) {
  const lines = [];
  const refusals = [];
  for (const entry of entries) {
    const { name, current, tarballStatus } = entry;
    if (typeof current !== "string") {
      // An unread tag is not the same as an absent one: treating a failed read as "nothing there" is how a guard
      // waves through the case it exists for.
      throw new TypeError(`the current value of ${tag} for ${name} was not read`);
    }
    if (tarballStatus !== 200) {
      // The publish can land in the registry's metadata before its bytes are served, and a half-published release is
      // exactly what the staging tag exists to keep out of `latest`. Both packages move together, so one missing
      // tarball stops both.
      refusals.push(`${name}: the ${version} tarball answered HTTP ${tarballStatus}, so it is not installable yet`);
      continue;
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

async function tarballStatus(url, fetchImpl = globalThis.fetch, requestTimeoutMs = 15_000) {
  // Every request is bounded. A registry that accepts the connection and never answers is the shape that hung the
  // verify steps; "unreachable" is the fail-closed answer, because a tarball that did not answer is not one the guard
  // can prove is installable, so the tag does not move.
  try {
    const response = await fetchImpl(url, {
      method: "HEAD",
      redirect: "follow",
      signal: globalThis.AbortSignal.timeout(requestTimeoutMs),
    });
    if (response.status !== 405) {
      return response.status;
    }
    // A registry that refuses HEAD is not a registry without the tarball: ask again the way an installer would.
    const fallback = await fetchImpl(url, { redirect: "follow", signal: globalThis.AbortSignal.timeout(requestTimeoutMs) });
    return fallback.status;
  } catch {
    return "unreachable";
  }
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
  const registry = args.registry ?? process.env.NPM_REGISTRY ?? "https://registry.npmjs.org";
  if (!tag || !version || !name || current === undefined) {
    console.error("[guard-release-dist-tag] --tag, --version, --name and --current are required.");
    process.exit(2);
  }
  if (createName && createCurrent === undefined) {
    console.error("[guard-release-dist-tag] --create-name was given without --create-current.");
    process.exit(2);
  }
  // A status is a number when the registry answered and a word when it did not ("unreachable"). Number() would turn
  // that word into NaN and the refusal would name "HTTP NaN", which tells the reader nothing about what happened.
  const asStatus = (value) => {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? String(value) : parsed;
  };
  const requestTimeoutMs = Number(args["request-timeout-ms"] ?? 15_000);
  const frameworkStatus =
    args["tarball-status"] ?? (await tarballStatus(tarballUrl(registry, name, version), globalThis.fetch, requestTimeoutMs));
  const entries = [{ name, current, tarballStatus: asStatus(frameworkStatus) }];
  if (createName) {
    const createStatus =
      args["create-tarball-status"] ??
      (await tarballStatus(tarballUrl(registry, createName, version), globalThis.fetch, requestTimeoutMs));
    entries.push({ name: createName, current: createCurrent, tarballStatus: asStatus(createStatus) });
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
    console.error(`[guard-release-dist-tag] ${tag} is left where it is. Nothing is repointed until every package for ${version} is installable and the move is forward.`);
    process.exit(1);
  }
  console.log(`[guard-release-dist-tag] ${tag} may move to ${version}.`);
}
