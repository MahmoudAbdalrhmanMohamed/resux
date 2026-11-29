import { createHash } from "node:crypto";
import { getStaticResumeBootstrapSource } from "./resume.js";

/**
 * The `script-src` hash sources of the two inline resume bootstrap scripts Resux can put in a page (one for pages
 * with deferred targets, one for pages without). Add them to `script-src` to run Resux under a strict
 * Content-Security-Policy with no `'unsafe-inline'` and no per-request nonce:
 *
 *   script-src 'self' ${getResumeBootstrapCspHashes().join(" ")}
 *
 * The hashes change when the bootstrap code changes (a framework upgrade), so compute them at build time from the
 * installed version instead of copying them by hand.
 */
export function getResumeBootstrapCspHashes(): string[] {
  return [false, true].map((deferred) => {
    const digest = createHash("sha256").update(getStaticResumeBootstrapSource(deferred), "utf8").digest("base64");
    return `'sha256-${digest}'`;
  });
}
