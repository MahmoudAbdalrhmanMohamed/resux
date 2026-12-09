import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderDocument } from "../src/runtime/index.js";
import { getStaticResumeBootstrapSource } from "../src/runtime/resume.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

// The text published in 1.8.7, captured from the installed package. A build with no page that sets resumeAtLoad has
// to emit exactly this, because its script hash in a strict Content-Security-Policy is computed from it.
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

describe("a build with no resumeAtLoad page keeps the 1.8.7 bootstrap", () => {
  it("is byte-identical to the published 1.8.7 text in both variants", () => {
    expect(getStaticResumeBootstrapSource(false)).toBe(fixture.plain);
    expect(getStaticResumeBootstrapSource(true)).toBe(fixture.deferred);
  });

  it("serves that text from the renderer for a page that did not opt in", () => {
    // End to end through the document, not just the builder: this is the text a browser is served, and the text a
    // strict CSP pins by hash. Forcing the renderer to gate unconditionally has to fail here.
    const served = inlineScript(renderDocument(clickPage()));
    expect(served).toBe(fixture.plain);
    expect(served).not.toContain("DOMContentLoaded");
  });

  it("starts at DOMContentLoaded only for a page that opted in", () => {
    for (const deferred of [false, true]) {
      const gated = getStaticResumeBootstrapSource(deferred, true);
      expect(gated).toContain("DOMContentLoaded");
      // The page that did not opt in still has the block, still waiting for the load event, byte for byte.
      expect(getStaticResumeBootstrapSource(deferred)).not.toContain("DOMContentLoaded");
      expect(getStaticResumeBootstrapSource(deferred)).toContain('window.addEventListener("load",boot,{once:true})');
      expect(Buffer.byteLength(gated, "utf8")).toBeGreaterThan(
        Buffer.byteLength(getStaticResumeBootstrapSource(deferred), "utf8"),
      );
    }
  });
});
