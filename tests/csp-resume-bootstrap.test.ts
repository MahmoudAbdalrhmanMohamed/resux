import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { renderDocument } from "../src/runtime/index.js";
import {
  getResumeBootstrapData,
  getResumeBootstrapSource,
  getResumeFailureWatchSource,
  getStaticResumeBootstrapSource,
} from "../src/runtime/resume.js";
import { getResumeBootstrapCspHashes } from "../src/runtime/resume-csp.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

const clickPage = (state: Record<string, unknown> = { count: 0 }, attr = "click") =>
  createRuntimeResult(`<button data-rx-on-${attr}="s0:c0:go">Go</button>`, {
    scopes: { s0: { id: "s0", moduleId: "c0", state, asyncData: {} } },
    modules: { c0: "/__resux/handlers/c0.mjs" },
  });
const deferredPage = (islands = false) =>
  createRuntimeResult(
    islands
      ? '<div data-rx-vue-island="x" data-rx-vue-trigger="visible"></div>'
      : '<section data-resux-enhancement="chart" data-resux-trigger="visible"></section>',
  );

const scripts = (html: string) =>
  [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)].map((match) => ({ attrs: match[1], text: match[2] }));
const executable = (html: string) => scripts(html).filter((script) => !/type="application\/json"/.test(script.attrs));
const sha = (text: string) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

describe("strict CSP: resume bootstrap is static and the payload is a JSON data block", () => {
  it("emits exactly one inline executable script, the bootstrap, and no inline payload assignment", () => {
    const html = renderDocument(clickPage());
    expect(html).not.toContain("window.__RESUX__=");
    expect(html).not.toContain("__RESUX_STATIC__=true");
    const inline = executable(html);
    expect(inline).toHaveLength(1);
    expect(inline[0].attrs).toContain('type="module"');
  });

  it("emits the DOMContentLoaded bootstrap only for a page that opted into resumeAtLoad", () => {
    const plain = executable(renderDocument(clickPage()))[0].text;
    // The page that did not opt in keeps the text it shipped with, so its script hash still matches.
    expect(plain).toBe(getStaticResumeBootstrapSource(false));
    expect(plain).not.toContain("DOMContentLoaded");

    const optedIn = createRuntimeResult(
      '<span data-rx-page data-rx-resume-at-load="true"><button data-rx-on-click="s0:c0:go">Go</button></span>',
      { scopes: { s0: { id: "s0", moduleId: "c0", state: {}, asyncData: {} } }, modules: { c0: "/__resux/handlers/c0.mjs" } },
    );
    const gated = executable(renderDocument(optedIn))[0].text;
    expect(gated).toContain("DOMContentLoaded");
    expect(gated).not.toBe(plain);
  });

  it("puts the page payload in an inert JSON block that parses back to the payload", () => {
    const result = clickPage({ count: 3, note: "a" });
    const html = renderDocument(result);
    const block = /<script type="application\/json" id="__rx_payload">([\s\S]*?)<\/script>/.exec(html);
    expect(block).not.toBeNull();
    expect(JSON.parse(block![1])).toEqual(JSON.parse(JSON.stringify(result.payload)));
  });

  it("keeps script-breaking text in the payload from ending the data block", () => {
    const html = renderDocument(clickPage({ evil: "</script><script>alert(1)</script><!--" }));
    expect(executable(html)).toHaveLength(1);
    expect(html).not.toContain("alert(1)</script>");
    const block = /id="__rx_payload">([\s\S]*?)<\/script>/.exec(html)!;
    expect(JSON.parse(block[1]).scopes.s0.state.evil).toBe("</script><script>alert(1)</script><!--");
  });

  it("gives every page the same bootstrap text, whatever its events", () => {
    const a = executable(renderDocument(clickPage({ n: 1 }, "click")))[0].text;
    const b = executable(renderDocument(clickPage({ n: 2 }, "submit")))[0].text;
    expect(a).toBe(b);
    expect(a).toBe(getStaticResumeBootstrapSource(false));
    expect(a).not.toContain('["click"]');
  });

  it("uses one other fixed text for pages with deferred targets (enhancements or islands)", () => {
    const enhancements = executable(renderDocument(deferredPage(false)))[0].text;
    const islands = executable(renderDocument(deferredPage(true)))[0].text;
    expect(enhancements).toBe(islands);
    expect(enhancements).toBe(getStaticResumeBootstrapSource(true));
    expect(enhancements).not.toBe(getStaticResumeBootstrapSource(false));
  });

  it("lists the sha256 of every inline bootstrap Resux can emit in the CSP helper", () => {
    const hashes = getResumeBootstrapCspHashes();
    // Two for pages that did not opt into resumeAtLoad, the same two again for a page that did, and the failure watcher
    // an eager page carries in front of its runtime module. A hash missing from this list is a strict-CSP app that
    // breaks on upgrade, which is worse than the diagnostic the script exists for.
    expect(hashes).toHaveLength(5);
    expect(hashes).toContain(sha(getResumeFailureWatchSource()));
    expect(hashes).toContain(sha(executable(renderDocument(clickPage()))[0].text));
    expect(hashes).toContain(sha(executable(renderDocument(deferredPage()))[0].text));
    expect(hashes).toContain(sha(getStaticResumeBootstrapSource(false, true)));
    expect(hashes).toContain(sha(getStaticResumeBootstrapSource(true, true)));
    for (const hash of hashes) expect(hash).toMatch(/^'sha256-[A-Za-z0-9+/]{43}='$/);
  });

  it("puts the failure watcher in front of an eager page's runtime module, with its hash in the policy", () => {
    // An eager page has no bootstrap, so the watcher is the only thing that can see the runtime module fail to load.
    // It is a classic script on purpose: a module script is deferred until the document is parsed, and the module's
    // fetch would already have failed by then.
    const eager = createRuntimeResult('<div data-rx-vue-island="x" data-rx-vue-trigger="immediate"></div>');
    const html = renderDocument(eager);
    const inline = executable(html).filter((script) => !/\bsrc=/.test(script.attrs));
    expect(inline).toHaveLength(1);
    expect(inline[0].text).toBe(getResumeFailureWatchSource());
    expect(inline[0].attrs, "classic, so it runs before the module's fetch starts").not.toContain('type="module"');
    expect(getResumeBootstrapCspHashes()).toContain(sha(inline[0].text));
    expect(html).toContain('src="/__resux/runtime-client.mjs"');
  });

  it("carries event names, runtime URL and deferred flags in a JSON block", () => {
    const html = renderDocument(clickPage({ n: 1 }, "submit"));
    const block = /<script type="application\/json" id="__rxb">([\s\S]*?)<\/script>/.exec(html);
    expect(JSON.parse(block![1])).toEqual({ e: ["submit"], r: "/__resux/runtime-client.mjs", d: false, v: false });
    const deferred = /id="__rxb">([\s\S]*?)<\/script>/.exec(renderDocument(deferredPage(true)))!;
    expect(JSON.parse(deferred[1]).v).toBe(true);
    expect(getResumeBootstrapData({ eventNames: ["click"], runtimeSrc: "/custom/rt.mjs?x=1" }).r).toBe("/custom/rt.mjs?x=1");
  });

  it("marks static output on the payload block", () => {
    const html = renderDocument(clickPage(), "Static", { isStatic: true });
    expect(html).toContain('id="__rx_payload" data-static>');
    expect(renderDocument(clickPage())).not.toContain("data-static");
  });

  it("keeps the nonce on the bootstrap for sites that also use one", () => {
    const html = renderDocument(clickPage(), "Nonce", { nonce: "abc123" });
    expect(executable(html)[0].attrs).toContain('nonce="abc123"');
  });

  it("keeps the validation limits on the bootstrap data", () => {
    expect(() => getResumeBootstrapData({ eventNames: Array.from({ length: 33 }, (_, i) => `e${i}`) })).toThrow(RangeError);
    expect(() => getResumeBootstrapData({ eventNames: ["x".repeat(65)] })).toThrow(RangeError);
    expect(getResumeBootstrapData({ eventNames: ["click", "click", "bad name"] }).e).toEqual(["click"]);
  });

  it("is the same code as the parameterized bootstrap, with only the header lines swapped", () => {
    const legacy = getResumeBootstrapSource({ eventNames: [] });
    // The opted-in variant, which keeps the DOMContentLoaded line the parameterized source has.
    const fixed = getStaticResumeBootstrapSource(false, true);
    const body = (text: string) => text.slice(text.indexOf("const __rxCleanups=[];"));
    expect(body(fixed)).toBe(body(legacy));
  });
});
