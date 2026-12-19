#!/usr/bin/env node
// Names the tag that points at a version, so a verify step checks the tag that really exists for that package.
//
// A release publishes under `staging-<version>` and moves the release tag only once every tarball serves. That leaves
// two tags a given version can legitimately sit on, and which one is right depends on how far the release got:
//
//   - a run that published the package itself: `staging-<version>`, and the release tag if the move already happened
//   - a retry of a release that failed part-way: whichever of the two the earlier run created
//   - a version published before the staging tags existed: the release tag, and there is no staging tag to find
//
// Guessing from the step's own conditions got this wrong for the retry: the framework package already existed, so the
// step verified the release tag, which the failed run had never moved. Reading the registry and naming the tag that
// actually points at the version is the same question asked of the source that knows.
//
// Usage: node scripts/pick-published-tag.mjs --name <pkg> --version <v> [--tag latest] [--registry URL]
//          [--tags-json '{"latest":"1.15.2"}'] [--attempts 12] [--delay-ms 10000]
//
// Prints the tag on stdout. Exit 0 when a tag points at the version, 1 when none does after the attempts, 2 on a usage
// error. `--tags-json` is the seam the tests use; without it the script reads the registry itself.
import { pathToFileURL } from "node:url";

/**
 * Picks the tag for `version` out of a dist-tags document, preferring the staging tag because it is the one a release
 * creates first and the one a retry can rely on. Returns null when no tag points at the version.
 */
export function pickPublishedTag({ version, releaseTag = "latest", tags }) {
  if (!tags || typeof tags !== "object") {
    throw new TypeError("the dist-tags document was not read");
  }
  const stagingTag = `staging-${version}`;
  if (tags[stagingTag] === version) return stagingTag;
  if (tags[releaseTag] === version) return releaseTag;
  return null;
}

export function describeTags({ version, tags }) {
  const entries = Object.entries(tags ?? {})
    .filter(([, value]) => typeof value === "string")
    .map(([key, value]) => `${key}=${value}`);
  return entries.length === 0
    ? `no dist-tags point anywhere, so ${version} is not published`
    : `dist-tags are ${entries.join(", ")}; none of them points at ${version}`;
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

async function readTags(registry, name, fetchImpl = globalThis.fetch, requestTimeoutMs = 15_000) {
  const url = `${registry.replace(/\/+$/, "")}/-/package/${name}/dist-tags`;
  // Bounded: a registry that accepts the connection and never answers must not hold the step open. The signal covers
  // the body read too, so a server that stalls mid-body is bounded the same way.
  const response = await fetchImpl(url, { redirect: "follow", signal: globalThis.AbortSignal.timeout(requestTimeoutMs) });
  if (response.status !== 200) {
    throw new Error(`${url} answered HTTP ${response.status}`);
  }
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const name = args.name ?? process.env.PACKAGE_NAME;
  const version = args.version ?? process.env.PACKAGE_VERSION;
  const releaseTag = args.tag ?? process.env.DIST_TAG ?? "latest";
  const registry = args.registry ?? process.env.NPM_REGISTRY ?? "https://registry.npmjs.org";
  if (!name || !version) {
    console.error("[pick-published-tag] --name and --version are required.");
    process.exit(2);
  }
  if (args["tags-json"] !== undefined) {
    let tags;
    try {
      tags = JSON.parse(args["tags-json"]);
    } catch {
      console.error("[pick-published-tag] --tags-json is not JSON.");
      process.exit(2);
    }
    const picked = pickPublishedTag({ version, releaseTag, tags });
    if (!picked) {
      console.error(`[pick-published-tag] ${name}: ${describeTags({ version, tags })}`);
      process.exit(1);
    }
    console.log(picked);
    process.exit(0);
  }
  const attempts = Number(args.attempts ?? 12);
  const delayMs = Number(args["delay-ms"] ?? 10_000);
  const requestTimeoutMs = Number(args["request-timeout-ms"] ?? 15_000);
  let lastReason = "the registry was never read";
  // One elapsed deadline: the attempts x delay budget has to cover the requests, not just the sleeps.
  const deadline = Date.now() + attempts * delayMs + requestTimeoutMs;
  for (let attempt = 1; attempt <= attempts && Date.now() < deadline; attempt += 1) {
    try {
      const remaining = Math.max(1_000, Math.min(requestTimeoutMs, deadline - Date.now()));
      const tags = await readTags(registry, name, globalThis.fetch, remaining);
      const picked = pickPublishedTag({ version, releaseTag, tags });
      if (picked) {
        console.log(picked);
        process.exit(0);
      }
      lastReason = describeTags({ version, tags });
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
    console.error(`[pick-published-tag] attempt ${attempt}/${attempts}: ${lastReason}`);
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(delayMs, deadline - Date.now()))));
    }
  }
  console.error(`[pick-published-tag] ${name}@${version}: ${lastReason}`);
  process.exit(1);
}
