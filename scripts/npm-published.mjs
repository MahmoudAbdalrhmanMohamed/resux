#!/usr/bin/env node
// Answers whether a package, or one version of it, is on the registry - and refuses to guess.
//
// `npm view` is the wrong instrument for this question. It exits non-zero for a version that is not there and for a
// token that is not allowed, and the publish job read both as "not published", which would publish over a version that
// is already on the registry. This asks the registry document directly and classifies the answer:
//
//   0  published    - the document answered 200 and names the version
//   1  absent       - an authoritative 404 whose body is the registry's own "Not found" error
//   2  unknown      - anything else: 401, 403, 5xx, a network error, a timeout, a 404 that is not the registry's own
//                     error body. The caller must fail rather than read this as absent.
//
// Usage: node scripts/npm-published.mjs --name resuxjs [--version 1.15.3] [--registry URL]
//          [--attempts 3] [--delay-ms 2000] [--request-timeout-ms 15000]

import { pathToFileURL } from "node:url";

const EXIT = { published: 0, absent: 1, unknown: 2 };

export function documentUrl(registry, name, version) {
  const base = registry.replace(/\/+$/, "");
  const path = name.startsWith("@") ? name.replace("/", "%2F") : encodeURIComponent(name);
  return version ? `${base}/${path}/${encodeURIComponent(version)}` : `${base}/${path}`;
}

/** Classifies one registry answer. Exported so the decision is tested without the network. */
export function classify({ status, body, version }) {
  if (status === 200) {
    if (!version) {
      return { state: "published", reason: `the registry document answered 200` };
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return { state: "unknown", reason: "the registry answered 200 with a body that is not JSON" };
    }
    if (parsed?.version !== version) {
      return { state: "unknown", reason: `the registry answered 200 for ${String(parsed?.version ?? "no version")}, not ${version}` };
    }
    return { state: "published", reason: `the registry answered 200 for ${version}` };
  }
  if (status === 404) {
    // The registry has two absence documents, and they are shaped differently:
    //   - an existing package asked for a version it does not have answers a JSON *string*:
    //     "version not found: 999.999.999"
    //   - a package that is not there at all answers a JSON object: {"error":"Not found"}
    // A 404 from a proxy, a misrouted host or a gateway is neither, and treating one as absence is how a publish lands
    // on top of a version that exists. The string form only counts when it names the version that was asked for.
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return { state: "unknown", reason: "a 404 whose body is not JSON, so not the registry's own absence document" };
    }
    if (typeof parsed === "string") {
      const named = /^version not found:\s*(\S+)\s*$/i.exec(parsed.trim());
      if (!version) {
        return { state: "unknown", reason: `the registry named a missing version (${parsed}) when no version was asked for` };
      }
      if (named && named[1] === version) {
        return { state: "absent", reason: `the registry answered 404 "${parsed}" for ${version}` };
      }
      return { state: "unknown", reason: `the registry answered 404 "${parsed}", which does not name ${version}` };
    }
    if (typeof parsed?.error === "string" && /not found/i.test(parsed.error)) {
      return { state: "absent", reason: `the registry answered 404 "${parsed.error}"` };
    }
    return { state: "unknown", reason: "a 404 that is not the registry's own not-found document" };
  }
  return { state: "unknown", reason: `the registry answered HTTP ${status}` };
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

async function probe(url, requestTimeoutMs, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, { redirect: "follow", signal: globalThis.AbortSignal.timeout(requestTimeoutMs) });
  const body = await response.text();
  return { status: response.status, body };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const name = args.name ?? process.env.PACKAGE_NAME;
  const version = args.version;
  const registry = args.registry ?? process.env.NPM_REGISTRY ?? "https://registry.npmjs.org";
  const attempts = Number(args.attempts ?? 3);
  const delayMs = Number(args["delay-ms"] ?? 2_000);
  const requestTimeoutMs = Number(args["request-timeout-ms"] ?? 15_000);
  if (!name) {
    console.error("[npm-published] --name is required.");
    process.exit(EXIT.unknown);
  }

  const url = documentUrl(registry, name, version);
  const deadline = Date.now() + attempts * delayMs;
  let lastReason = "the registry was never read";
  for (let attempt = 1; attempt <= attempts && Date.now() < deadline; attempt += 1) {
    try {
      const answer = await probe(url, Math.max(1_000, Math.min(requestTimeoutMs, deadline - Date.now())));
      const verdict = classify({ ...answer, version });
      if (verdict.state !== "unknown") {
        console.log(`[npm-published] ${name}${version ? `@${version}` : ""}: ${verdict.state} - ${verdict.reason}`);
        process.exit(EXIT[verdict.state]);
      }
      lastReason = verdict.reason;
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
    console.error(`[npm-published] attempt ${attempt}/${attempts}: ${lastReason}`);
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(delayMs, deadline - Date.now()))));
    }
  }

  // Never exit 1 here: a question this could not answer is not the same answer as "absent".
  console.error(
    `[npm-published] ${name}${version ? `@${version}` : ""}: unknown - ${lastReason}. ` +
      `Not treated as absent: an unreadable registry is not an empty one.`,
  );
  process.exit(EXIT.unknown);
}
