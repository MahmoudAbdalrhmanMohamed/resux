#!/usr/bin/env node
// Confirms a package that was just published is really installable from the registry: the tarball for that exact
// version serves, the package inside it is that version, and the dist-tag points at it. 1.10.2 shipped with latest
// pointing at a version whose tarball answered 404 for about nine minutes while the publish job reported success, so
// this checks the two documents together rather than trusting the publish step's exit code.
//
// Usage: node scripts/verify-published-package.mjs --name <pkg> --version <x.y.z> [--dist-tag latest]
//          [--registry https://registry.npmjs.org] [--attempts 20] [--delay-ms 30000]
//
// Note when running it by hand: it checks that the given dist-tag points at the given version, which is what a publish
// job needs. Checking an older version that is no longer tagged latest therefore fails by design; pass --dist-tag with
// the tag that version actually sits on, or expect the tag check to report where latest really is.
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

export function tarballUrl(registry, name, version) {
  return `${registry.replace(/\/+$/, "")}/${name}/-/${name}-${version}.tgz`;
}

export function distTagsUrl(registry, name) {
  return `${registry.replace(/\/+$/, "")}/-/package/${name}/dist-tags`;
}

/** The version a packed tarball declares, read out of the tar's `package/package.json`. */
export function versionFromTarball(buffer) {
  const tar = gunzipSync(buffer);
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) {
      break;
    }
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const size = Number.parseInt(header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim(), 8);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    if (name === "package/package.json") {
      return JSON.parse(body.toString("utf8")).version;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("the tarball has no package/package.json");
}

/**
 * Polls until the tarball serves with the expected version and the dist-tag points at it. Throws with the URLs it
 * tried and how many attempts it made, so a red job says what was missing without anyone guessing.
 */
export async function verifyPublishedPackage(options) {
  const {
    name,
    version,
    distTag = "latest",
    registry = "https://registry.npmjs.org",
    attempts = 20,
    delayMs = 30_000,
    // A registry that accepts the connection and never answers must not hold the job open: the attempt budget bounds
    // the sleeps, and this bounds each request, body included. AbortSignal.timeout covers the body read as well as the
    // headers, so a server that sends headers and stalls mid-body is bounded too.
    requestTimeoutMs = 15_000,
    fetchImpl = globalThis.fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = () => {},
  } = options;
  const tarball = tarballUrl(registry, name, version);
  const tags = distTagsUrl(registry, name);
  let lastTarball = "not attempted";
  let lastTag = "not attempted";
  // One elapsed deadline for the whole stage. `attempts x delayMs` is the budget the workflow documents, and it has to
  // cover the requests as well as the sleeps, or a slow registry turns a sixteen-minute check into an unbounded one.
  // The budget is the sleeps plus one request's worth of slack: without the slack, a caller with a small delay
  // (a test, or a fast registry) would have a deadline shorter than a single request and stop after one attempt.
  const deadline = Date.now() + attempts * delayMs + requestTimeoutMs;
  // Clamped to what is left of the budget: the last request may not run past the deadline the stage documents.
  const bounded = (url) =>
    fetchImpl(url, {
      redirect: "follow",
      signal: globalThis.AbortSignal.timeout(Math.max(1_000, Math.min(requestTimeoutMs, deadline - Date.now()))),
    });

  for (let attempt = 1; attempt <= attempts && Date.now() < deadline; attempt += 1) {
    try {
      const response = await bounded(tarball);
      if (response.status === 200) {
        const packed = versionFromTarball(Buffer.from(await response.arrayBuffer()));
        lastTarball = packed === version ? "ok" : `tarball holds ${packed}`;
      } else {
        lastTarball = `HTTP ${response.status}`;
      }
    } catch (error) {
      lastTarball = error instanceof Error ? error.message : String(error);
    }

    try {
      const response = await bounded(tags);
      if (response.status === 200) {
        const published = await response.json();
        const tagged = published?.[distTag];
        lastTag = tagged === version ? "ok" : `points at ${tagged ?? "nothing"}`;
      } else {
        lastTag = `HTTP ${response.status}`;
      }
    } catch (error) {
      lastTag = error instanceof Error ? error.message : String(error);
    }

    if (lastTarball === "ok" && lastTag === "ok") {
      log(`[verify-published-package] ${name}@${version} serves at ${tarball} and ${distTag} points at it (attempt ${attempt}).`);
      return { attempts: attempt, tarballUrl: tarball, distTagsUrl: tags };
    }
    log(`[verify-published-package] attempt ${attempt}/${attempts}: tarball ${lastTarball}, tag ${distTag} ${lastTag}`);
    if (attempt < attempts) {
      // Never sleep past the deadline: the last attempt starts inside the budget, not one delay after it.
      await sleep(Math.max(0, Math.min(delayMs, deadline - Date.now())));
    }
  }

  // Which of the two failures this was matters to whoever reads the red job: a registry that has the version in its
  // document but not the tarball yet is catching up and a re-run will pass, while a document with no such version at
  // all means the publish never landed and a re-run will publish it. One extra read, only on the failing path.
  let registryDocument = "could not be read";
  try {
    const response = await fetchImpl(`${registry.replace(/\/+$/, "")}/${name}`, {
      redirect: "follow",
      signal: globalThis.AbortSignal.timeout(requestTimeoutMs),
    });
    if (response.status === 200) {
      const document = await response.json();
      const publishedAt = document?.time?.[version];
      registryDocument = publishedAt
        ? `lists ${name}@${version} (published ${publishedAt}), so the registry has the publish and has not finished serving the tarball`
        : `does not list ${name}@${version} at all, so the publish never landed`;
    } else {
      registryDocument = `answered HTTP ${response.status}`;
    }
  } catch (error) {
    registryDocument = error instanceof Error ? error.message : String(error);
  }

  throw new Error(
    `[verify-published-package] ${name}@${version} is not installable after ${attempts} attempts: `
    + `${tarball} answered ${lastTarball} and ${tags} reported ${distTag} ${lastTag}. `
    + `The registry document for ${name} ${registryDocument}.`,
  );
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) continue;
    options[key] = value;
    index += 1;
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const name = args.name ?? process.env.PACKAGE_NAME;
  const version = args.version ?? process.env.PACKAGE_VERSION;
  if (!name || !version) {
    console.error("[verify-published-package] --name and --version are required.");
    process.exit(2);
  }
  try {
    await verifyPublishedPackage({
      name,
      version,
      distTag: args["dist-tag"] ?? process.env.DIST_TAG ?? "latest",
      registry: args.registry ?? process.env.NPM_REGISTRY ?? "https://registry.npmjs.org",
      attempts: Number(args.attempts ?? 20),
      delayMs: Number(args["delay-ms"] ?? 30_000),
      requestTimeoutMs: Number(args["request-timeout-ms"] ?? 15_000),
      log: (line) => console.log(line),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
