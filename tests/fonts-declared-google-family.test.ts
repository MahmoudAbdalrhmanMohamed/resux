import { describe, expect, it } from "vitest";
import { classifyDeclaredGoogleFamilies, googleStylesheetUrl } from "../src/fonts/variable-range.js";

// A Google-hosted family the project declared is delivered by the runtime stylesheet link when the build self-hosted
// nothing for it, so whether that link answers is the whole question. The rule has three answers and only one of them
// stops a build: Google serves it (the link is the route, warn), Google answers and does not serve it (the declaration
// cannot be honoured and the page would fall back to a system font, refuse), Google did not answer (no evidence about
// the family, and an outage on someone else's side must not stop a build, warn and keep the link).

describe("a declared Google family the build did not self-host", () => {
  it("refuses only the families Google answered for and does not serve", () => {
    const outcome = classifyDeclaredGoogleFamilies([
      { name: "Inter", probe: { served: true, reachable: true } },
      { name: "NotARealFontFamilyXyz", probe: { served: false, reachable: true } },
      { name: "OutageFamily", probe: { served: false, reachable: false } },
    ]);
    expect(outcome.unserved).toEqual(["NotARealFontFamilyXyz"]);
    expect(outcome.unchecked).toEqual(["OutageFamily"]);
  });

  it("keeps a served family and an unchecked one out of the refusal", () => {
    const outcome = classifyDeclaredGoogleFamilies([
      { name: "Inter", probe: { served: true, reachable: true } },
      { name: "OutageFamily", probe: { served: false, reachable: false } },
    ]);
    expect(outcome.unserved).toEqual([]);
    expect(outcome.unchecked).toEqual(["OutageFamily"]);
  });

  it("probes the same URL the page will request", () => {
    // The query the build puts in the link is the query the probe has to ask about, or the check answers a question
    // the page never asks: a weight range that Google refuses is a 400 on the page's own link.
    expect(googleStylesheetUrl("Inter:wght@100..900")).toBe(
      "https://fonts.googleapis.com/css2?family=Inter:wght@100..900&display=swap",
    );
  });
});
