import os from "node:os";
import { describe, expect, it } from "vitest";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";

// A runtime refusal named the matched pattern and nothing else - four characters, no offset, no shape - so a red on a
// runner could not be answered without reproducing it. The line now prints the offset and a masked window around the
// hit, the shape the built-output pass already prints, and says so when a hit only exists in a normalized variant.

function scanner(appRoot = os.tmpdir()) {
  const lines: string[] = [];
  const instance = createHalalResponseScanner({ appRoot, policy: {}, logger: (line) => lines.push(line) });
  return { instance, lines };
}

describe("a runtime refusal says where the hit is", () => {
  it("prints the offset and a masked window", async () => {
    const { instance, lines } = scanner();
    await instance.scanResponse({ kind: "html", route: "/", body: "<p>csamporn</p>" });
    const line = lines.join("\n");
    expect(line).toContain("offset 3");
    // The matched letters are masked and the shape around them is printed, so the next red names the form that tripped.
    // The rule matches the whole glued form ("csamporn"), so the mask covers all eight letters and the shape printed
    // either side is the paragraph itself.
    expect(line).toContain("<p>********</p>");
    // The window never shows the page's letters; the rule's own matched text is named in the "matched:" field, as it
    // always was, and that is the only place the word appears.
    expect(line).not.toContain("<p>csamporn</p>");
  });

  it("says when a hit only exists in a normalized variant instead of inventing an offset", async () => {
    const { instance, lines } = scanner();
    const verdict = await instance.scanResponse({ kind: "html", route: "/", body: "<p>c s a m</p>" });
    expect(verdict.outcome).toBe("refuse");
    expect(lines.join("\n")).toContain("matched through a normalized variant");
  });
});

describe("the runtime scan reads a body without the build's own paths", () => {
  it("does not refuse a page whose only match is inside the app root's path", async () => {
    // The same class the source and built-output passes close: a root named at random is a machine value, and a page
    // that prints it - a manifest field, an error quoting a file - is not content. This pass is the one a rendered page
    // goes through, and it was the only one that never blanked it.
    const root = "/tmp/resux-browser-CsAmUf";
    const { instance } = scanner(root);
    const verdict = await instance.scanResponse({
      kind: "html",
      route: "/",
      body: `<p>built at ${root}/browser-app</p>`,
    });
    expect(verdict.outcome).toBe("allow");
  });

  it("still refuses the term written as a word in the same body", async () => {
    const { instance } = scanner("/tmp/resux-browser-CsAmUf");
    const verdict = await instance.scanResponse({ kind: "html", route: "/", body: "<p>csamporn</p>" });
    expect(verdict.outcome).toBe("refuse");
  });
});
