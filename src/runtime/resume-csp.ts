import { createHash } from "node:crypto";
import { getBuiltinFrameworkStyleSource } from "./index.js";
import { getVideoStyleSource } from "./video-css.js";
import { getResumeFailureWatchSource, getStaticResumeBootstrapSource } from "./resume.js";
import { inlineScriptCspHash } from "../head/csp-hash.js";

/**
 * The `script-src` hash sources of the inline resume bootstrap scripts Resux can put in a page: one for pages with
 * deferred targets and one for pages without, and the same two again for a page that sets `resumeAtLoad`, whose
 * bootstrap carries the extra block. Add them to `script-src` to run Resux under a strict Content-Security-Policy
 * with no `'unsafe-inline'` and no per-request nonce:
 *
 *   script-src 'self' ${getResumeBootstrapCspHashes().join(" ")}
 *
 * An app with no page that sets `resumeAtLoad` only ever emits the first two, so its policy is unchanged from the
 * previous version. The hashes change when the bootstrap code changes (a framework upgrade), so compute them at
 * build time from the installed version instead of copying them by hand.
 */
export interface ResumeBootstrapCspVariant {
  deferred: boolean;
  resumeAtLoad: boolean;
  hasLazyMedia: boolean;
  hash: string;
}

/**
 * The variants of the inline bootstrap a page can carry, with the hash of each. Exported so a build can check a
 * configured policy against the exact set rather than against a count: the list grew from four to eight when the
 * lazy-media scheduler became conditional, and a policy that pins one lazy variant but not the other blocks the
 * bootstrap on whichever half of its pages it left out.
 *
 * @internal
 */
export function getResumeBootstrapCspVariants(): ResumeBootstrapCspVariant[] {
  const variants: ResumeBootstrapCspVariant[] = [];
  for (const deferred of [false, true]) {
    for (const resumeAtLoad of [false, true]) {
      for (const hasLazyMedia of [false, true]) {
        const digest = createHash("sha256")
          .update(getStaticResumeBootstrapSource(deferred, resumeAtLoad, hasLazyMedia), "utf8")
          .digest("base64");
        variants.push({ deferred, resumeAtLoad, hasLazyMedia, hash: `'sha256-${digest}'` });
      }
    }
  }
  return variants;
}

export function getResumeBootstrapCspHashes(): string[] {
  const hashes = getResumeBootstrapCspVariants().map((variant) => variant.hash);
  // An eager page carries no bootstrap, but it does carry the small script that marks the page pending and catches its
  // runtime module failing to load. Its hash belongs in the same list: a policy built from this function is what the
  // docs tell people to use, and a hash missing here is a strict-CSP app that breaks on upgrade.
  const failureWatch = createHash("sha256").update(getResumeFailureWatchSource(), "utf8").digest("base64");
  return [...hashes, `'sha256-${failureWatch}'`];
}

/**
 * The `style-src` hash source of the built-in `<style>` element Resux puts in every page. It carries the layout
 * rules for `v-if`/`v-for` wrappers and the default loading indicator, and it is identical on every request, so one
 * hash covers it:
 *
 *   style-src 'self' ${getBuiltinStyleCspHash()}
 *
 * The hash changes when the built-in styles change (a framework upgrade), so compute it at build time.
 */
export function getBuiltinStyleCspHash(): string {
  return `'sha256-${createHash("sha256").update(getBuiltinFrameworkStyleSource(), "utf8").digest("base64")}'`;
}

/**
 * The `style-src` hash source of the media player's `<style>` element. Resux emits it only on a page that renders a
 * video, and the media runtime injects the same text after a client-side navigation to such a page, so a page
 * without a video never needs this hash and a page with one needs both:
 *
 *   style-src 'self' ${getBuiltinStyleCspHash()} ${getVideoStyleCspHash()}
 */
export function getVideoStyleCspHash(): string {
  return `'sha256-${createHash("sha256").update(getVideoStyleSource(), "utf8").digest("base64")}'`;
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
