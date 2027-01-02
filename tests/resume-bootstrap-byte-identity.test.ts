import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderDocument } from "../src/runtime/index.js";
import { getStaticResumeBootstrapSource } from "../src/runtime/resume.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

// The bootstrap text this build emits, captured from it. A build with no page that sets resumeAtLoad has to emit
// exactly this, because a strict Content-Security-Policy pins the script's hash and any change to these bytes moves it.
//
// The file was the 1.8.7 text until the link-click block landed. That change is deliberately not gated behind
// resumeAtLoad, because the block is needed on every page that can navigate, so the text moved for everyone and this
// fixture moved with it. It moved again for the early-interaction fix, which adds the early listeners and the five
// second ceiling to the resume path - also not gated, because a keyboard press on a deferred island needs it on every
// page that has one. It moved once more for a comment: the note beside the ceiling said the queued press was dropped
// when the ceiling expired, which is not what the race does, and the note was removed from the shipped text rather than
// corrected in place, so the deferred bootstrap is 212 B shorter (14,786 B to 14,574 B) and the explanation now sits
// above getResumeBootstrapSource() in src/runtime/resume.ts, where it costs no bytes. The plain text did not move,
// because the block it belonged to is cut from that variant. It moved once more for the resume marker: the bootstrap
// now sets data-rx-resume="pending" and arms a ten second watchdog, which is 23 B on the plain text (6,296 B to
// 6,319 B) and 100 B on the deferred text (14,833 B to 14,933 B). It moved once more for the rule that a click is held
// only when something is already coming for it: a same-origin link is held when it carries a handler, and let through
// otherwise. That change is 61 B shorter on both texts (deferred 14,933 B to
// 14,872 B, plain 6,319 B to 6,258 B), because the three-line note it replaced with one line cost more than the check
// it added. It moved once more for the release: a held click used to be a lost one when the runtime never arrived, so
// the bootstrap now gives it back to the browser on the failure marker and at a five second bound, and it drops that
// navigation if another listener cancels the click or a same-document navigation supersedes it, navigates natively when
// a registered runtime has no click handler to take it, and refuses to hold a link that carries its own navigation
// intent (a target or a download), and leaves a click with a modifier to the browser. Raw, that is 668 B on the deferred
// text (14,872 B to 15,540 B) and 668 B on the plain text (6,258 B to 6,926 B), both measured against the text at
// 86f8d855, which is the head before the rule, after the prefetch clause was spent to pay for the guards. Against a raw
// cap raised from 14,960 B to 15,590 B. It moved once more for the lazy-media deferral: a managed image the build marked lazy
// stops forcing the eager boot, and the bootstrap gains the observer that loads the runtime when the picture approaches
// the viewport, with a fallback that loads it at once where the observer is missing or refuses an element's options. That
// is 1,063 B on both texts (deferred 15,540 B to 16,603 B, plain 6,926 B to 7,989 B), against a raw cap raised from
// 15,590 B to 16,700 B. Its job is unchanged: pin what ships and fail when it drifts, so a CSP break is a decision rather
// than a surprise.
const fixture = JSON.parse(
  readFileSync(path.join(process.cwd(), "tests", "fixtures", "resume-bootstrap-1.8.7.json"), "utf8"),
) as { deferred: string; plain: string };

const clickPage = () =>
  createRuntimeResult('<button data-rx-on-click="s0:c0:go">Go</button>', {
    scopes: { s0: { id: "s0", moduleId: "c0", state: { count: 0 }, asyncData: {} } },
    modules: { c0: "/__resux/handlers/c0.mjs" },
  });
const inlineScript = (html: string) =>
  [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter((match) => !/type="application\/json"/.test(match[1]))
    .map((match) => match[2])[0];

describe("the bootstrap text a strict CSP pins", () => {
  it("is byte-identical to the pinned text in both variants", () => {
    expect(getStaticResumeBootstrapSource(false, false, true)).toBe(fixture.plain);
    expect(getStaticResumeBootstrapSource(true, false, true)).toBe(fixture.deferred);
  });

  it("serves that text from the renderer for a page that did not opt in", () => {
    // End to end through the document, not just the builder: this is the text a browser is served, and the text a
    // strict CSP pins by hash. The page below has no media node, so it gets the text without the scheduler - which is
    // not the recorded one, and that difference is the point: the recorded text is what a page WITH media still gets,
    // asserted on the same path just below.
    const served = inlineScript(renderDocument(clickPage()));
    expect(served).toBe(getStaticResumeBootstrapSource(false, false, false));
    expect(served).not.toContain("DOMContentLoaded");
    expect(served).not.toContain("__rxScheduleLazyMedia");
    expect(served).not.toBe(fixture.plain);

    const mediaPage = createRuntimeResult(
      '<img data-rx-lazy-image="true" src="/photo.png"><button data-rx-on-click="s0:c0:go">Go</button>',
      { scopes: { s0: { id: "s0", moduleId: "c0", state: { count: 0 }, asyncData: {} } }, modules: { c0: "/__resux/handlers/c0.mjs" } },
    );
    const servedWithMedia = inlineScript(renderDocument(mediaPage));
    expect(servedWithMedia).toBe(fixture.plain);
    expect(servedWithMedia).toContain("__rxScheduleLazyMedia");
  });

  it("starts at DOMContentLoaded only for a page that opted in", () => {
    for (const deferred of [false, true]) {
      const gated = getStaticResumeBootstrapSource(deferred, true, true);
      expect(gated).toContain("DOMContentLoaded");
      // The page that did not opt in still has the block, still waiting for the load event, byte for byte.
      expect(getStaticResumeBootstrapSource(deferred, false, true)).not.toContain("DOMContentLoaded");
      expect(getStaticResumeBootstrapSource(deferred, false, true)).toContain('window.addEventListener("load",boot,{once:true})');
      expect(Buffer.byteLength(gated, "utf8")).toBeGreaterThan(
        Buffer.byteLength(getStaticResumeBootstrapSource(deferred, false, true), "utf8"),
      );
    }
  });
});
