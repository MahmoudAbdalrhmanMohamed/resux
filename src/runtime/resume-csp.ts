import { createHash } from "node:crypto";
import { getBuiltinFrameworkStyleSource } from "./index.js";
import { getStaticResumeBootstrapSource } from "./resume.js";
import { inlineScriptCspHash } from "../head/csp-hash.js";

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

/**
 * The `style-src` hash source of the built-in `<style>` element Resux puts in every page. It carries the layout
 * rules for `v-if`/`v-for` wrappers and the media player, and it is identical on every request, so one hash covers
 * it:
 *
 *   style-src 'self' ${getBuiltinStyleCspHash()}
 *
 * The hash changes when the built-in styles change (a framework upgrade), so compute it at build time.
 */
export function getBuiltinStyleCspHash(): string {
  return `'sha256-${createHash("sha256").update(getBuiltinFrameworkStyleSource(), "utf8").digest("base64")}'`;
}

/**
 * The `script-src` hash source of an inline script you add through `useHead`, `app.head.script` or a module:
 *
 *   script-src 'self' ${getInlineScriptCspHash(snippet)}
 *
 * Resux drops an inline head script when the page's Content-Security-Policy does not allow it. With this hash in
 * the policy the script is kept and runs. Pass the same text you give as `innerHTML` (or `textContent`); the hash
 * is taken over the text as Resux emits it. Change one character of the snippet and the hash changes.
 */
export function getInlineScriptCspHash(source: string): string {
  return inlineScriptCspHash(source);
}
