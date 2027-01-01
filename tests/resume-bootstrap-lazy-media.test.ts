import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { getClientRuntimeBootPlan, renderDocument } from "../src/runtime/index.js";
import { getStaticResumeBootstrapSource } from "../src/runtime/resume.js";
import { getResumeBootstrapCspHashes } from "../src/runtime/resume-csp.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

// The lazy-media scheduler cannot live in the runtime - deciding when to fetch the runtime is the point, and it has to
// run before any script request - so it is inlined into the bootstrap. Inlining it into every interactive page made a
// page with no media pay 1,063 bytes for a function whose first act is an early return. The scheduler is now emitted
// only for a document that carries a lazy media node, decided from the rendered HTML.

const interactionPage = (body: string) =>
  createRuntimeResult(body, {
    scopes: { s0: { id: "s0", moduleId: "c0", state: { count: 0 }, asyncData: {} } },
    modules: { c0: "/__resux/handlers/c0.mjs" },
  });

describe("the inline resume bootstrap and the lazy-media scheduler", () => {
  it("carries the scheduler in a document that rendered a lazy media node", () => {
    const withImage = interactionPage(
      '<img data-rx-lazy-image="true" src="/photo.png" alt=""><button data-rx-on-click="s0:c0:increment">Go</button>',
    );
    expect(getClientRuntimeBootPlan(withImage).mode).toBe("interaction");
    const document = renderDocument(withImage);
    expect(document).toContain("__rxScheduleLazyMedia");
    expect(document).toContain('data-rx-lazy-image="true"');
  });

  it("leaves the scheduler out of a document with no lazy media node", () => {
    const withoutMedia = interactionPage('<button data-rx-on-click="s0:c0:increment">Go</button>');
    expect(getClientRuntimeBootPlan(withoutMedia).mode).toBe("interaction");
    const document = renderDocument(withoutMedia);
    // The page still resumes on its first interaction: only the scheduler is gone.
    expect(document).not.toContain("__rxScheduleLazyMedia");
    expect(document).toContain("const __rxEvents=__rxBoot.e;");
    expect(document).toContain("import(request)");
  });

  it("reads the attribute the way the browser does, and only inside a tag", () => {
    // The plan and the bootstrap ask the same question of the same HTML, so an attribute the browser treats as present
    // cannot be missing here: an uppercase one is the same attribute, and a build that planned the page for interaction
    // while emitting the bootstrap without the scheduler would leave the image unable to load the runtime at all.
    const uppercase = interactionPage(
      '<IMG DATA-RX-LAZY-IMAGE="true" SRC="/photo.png"><button data-rx-on-click="s0:c0:increment">Go</button>',
    );
    expect(renderDocument(uppercase)).toContain("__rxScheduleLazyMedia");
    // Outside a tag it is not an attribute: a page that documents the name, or mentions it in a script, has no media.
    const mentioned = interactionPage(
      '<p>use data-rx-lazy-image="true" to defer</p><script>const name = "data-rx-lazy-image";</script>'
      + '<button data-rx-on-click="s0:c0:increment">Go</button>',
    );
    expect(renderDocument(mentioned)).not.toContain("__rxScheduleLazyMedia");
  });

  it("removes the scheduler and its call, and nothing else", () => {
    const call = "__rxScheduleLazyMedia();";
    for (const deferred of [false, true]) {
      const withScheduler = getStaticResumeBootstrapSource(deferred, false, true);
      const without = getStaticResumeBootstrapSource(deferred, false, false);
      const start = withScheduler.indexOf("// A lazy managed image needs the runtime");
      const end = withScheduler.indexOf(call, start);
      expect(start).toBeGreaterThan(-1);
      // The boundary itself, not a value re-derived with the same slicing: what precedes the block is the end of the
      // previous function and what follows it is the start of the next one. A wrong boundary leaves a fragment behind.
      expect(withScheduler.slice(0, start).endsWith("}\n")).toBe(true);
      expect(withScheduler.slice(end + call.length).startsWith("\n")).toBe(true);
      expect(without).toBe(withScheduler.slice(0, start) + withScheduler.slice(end + call.length + 1));
      expect(without).not.toContain("function __rxScheduleLazyMedia");
      // The line that follows the call is the next block's, so a boundary that ate one line too many shows here. Only
      // the deferred variant has a following block: the other one has its deferred-target code stripped.
      if (deferred) {
        expect(withScheduler.slice(end + call.length + 1).startsWith("__rxScheduleDeferredTargets();")).toBe(true);
      }
      // The deferred-target block also observes intersections, so the scheduler is identified by its own name.
      expect(without).not.toContain("__rxScheduleLazyMedia");
    }
  });

  it("measures the bytes the two variants serve", () => {
    // The page the change is for: no media, so it goes back to the bootstrap it had before the scheduler, which is the
    // 1.20.1 figure. The gzip line is what a visitor downloads; brotli is what a browser accepting it receives.
    const withoutScheduler = getStaticResumeBootstrapSource(false, false, false);
    const withScheduler = getStaticResumeBootstrapSource(false, false, true);
    expect(Buffer.byteLength(withoutScheduler)).toBe(6926);
    expect(gzipSync(withoutScheduler).byteLength).toBe(2310);
    expect(Buffer.byteLength(withScheduler)).toBe(7989);
    expect(gzipSync(withScheduler).byteLength).toBe(2689);
  });

  it("gives a strict CSP a hash for both variants", () => {
    // Two more texts than before, so the documented hash list has to carry them or a strict-CSP app breaks on a page
    // that does carry media.
    const hashes = getResumeBootstrapCspHashes();
    expect(hashes).toHaveLength(9);
    for (const deferred of [false, true]) {
      for (const hasLazyMedia of [false, true]) {
        const source = getStaticResumeBootstrapSource(deferred, false, hasLazyMedia);
        const digest = createHash("sha256").update(source, "utf8").digest("base64");
        expect(hashes).toContain(`'sha256-${digest}'`);
      }
    }
  });
});
