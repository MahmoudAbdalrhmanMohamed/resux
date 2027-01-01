import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getResumeBootstrapSource } from "../src/runtime/resume.js";

// Pages with no deferred enhancement or Vue island targets do not need the trigger scheduling code
// (visible, idle, interaction, manual), so the bootstrap leaves it out. Pages with such targets get it.

const runtimeSrc = "data:text/javascript,globalThis.__rxProbeLoaded=(globalThis.__rxProbeLoaded||0)+1;globalThis.__RESUX_DISPATCH_RESUMED_EVENT__=(name)=>{globalThis.__rxProbeDispatched=name;};";

describe("resume bootstrap: deferred code is conditional", () => {
  it("leaves the deferred trigger code out of a plain resumable page", () => {
    const source = getResumeBootstrapSource({ eventNames: ["click", "input"] });
    expect(source).not.toContain("__rxScheduleTarget");
    expect(source).not.toContain("__rxFindInteractionBoundary");
    expect(source).not.toContain("__RESUX_ACTIVATE_DEFERRED__");
    // The guard exists to prove a plain page carries no deferred trigger code, in bytes as well as by the markers above.
    // Its ceiling is derived from the budget file rather than copied: this file used to hold its own 7,090 B, which was
    // correct until the budget moved and then quietly measured a different question. Measured on this head, every
    // variant this file can see:
    //   this builder, plain ............................ 7,966 B
    //   this builder, deferred enhancements + islands .. 16,568 B
    //   getStaticResumeBootstrapSource(false, false, true) .......... 7,989 B (the text the byte-identity fixture pins)
    //   getStaticResumeBootstrapSource(true, false, true) ........... 16,603 B (the same, deferred)
    // The ceiling is the deferred budget less the 7,000 B the docs say a page without deferred targets skips: it is not
    // the budget itself, because the budget caps the deferred text a page serves and this variant is meant to be
    // materially below it, and it is not the measured gap either, because the point is to fail when the cut stops
    // happening rather than to describe it.
    const { inlineBootstrapRawBytes } = JSON.parse(
      readFileSync(new URL("../perf-budgets.json", import.meta.url), "utf8"),
    ) as { inlineBootstrapRawBytes: number };
    expect(Buffer.byteLength(source)).toBeLessThan(inlineBootstrapRawBytes - 7000);
  });

  it("keeps it when enhancements or Vue islands are deferred", () => {
    for (const options of [{ deferEnhancements: true }, { deferVueIslands: true }, { deferEnhancements: true, deferVueIslands: true }]) {
      const source = getResumeBootstrapSource({ eventNames: ["click"], ...options });
      expect(source).toContain("__rxScheduleDeferredTargets();");
      expect(source).toContain("__rxFindInteractionBoundary(event.target)");
      expect(source).toContain("__RESUX_ACTIVATE_DEFERRED__=__rxActivateManual");
    }
  });

  it("still loads the runtime and dispatches the first event on a plain page", () => {
    const source = getResumeBootstrapSource({ eventNames: ["click"], runtimeSrc });
    // Run in plain Node so the bootstrap's dynamic import() is the real one.
    const script = `
      const listeners = {};
      const button = { nodeType: 1, parentElement: null, hasAttribute: (n) => n === "data-rx-on-click", getAttribute: () => "" };
      const fakeDocument = { documentElement: { dataset: {} }, addEventListener: (n, l) => { listeners[n] = l; }, removeEventListener() {}, querySelectorAll: () => [] };
      new Function("document", "window", ${JSON.stringify(source)})(fakeDocument, {});
      listeners.click({ target: button, type: "click", cancelable: true, preventDefault() {}, stopPropagation() {} });
      await new Promise((resolve) => setTimeout(resolve, 150));
      // The probe runtime never reports back, so the marker stays pending and the watchdog would fire ten seconds
      // later and hold this child process open for that long. Clear it: what this test asserts happens well before it.
      clearTimeout(globalThis.__rxWatch);
      console.log(JSON.stringify({ events: Object.keys(listeners), loaded: globalThis.__rxProbeLoaded, dispatched: globalThis.__rxProbeDispatched }));
    `;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    expect(JSON.parse(out.trim())).toEqual({ events: ["click"], loaded: 1, dispatched: "click" });
  });
});
