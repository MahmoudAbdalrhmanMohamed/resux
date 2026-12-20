import { describe, expect, it } from "vitest";
import { firstResolvableFamily } from "../src/fonts/scan.ts";
import { startMediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

const page = '<template><main class="page">hello</main></template>';

// `SFMono-Regular` is what GitHub's own stylesheet writes for its monospace stack and what `Apple Color Emoji` is in
// the same stacks; both are installed on macOS and neither is a font a provider serves. Before they were in the system
// list the scanner read them as families to fetch, so a project whose CSS carried either one stopped building with a
// message telling it to ignore a font it never meant to load.
//
// One case per family, each asserting the family is skipped rather than returned: delete the entry from
// SYSTEM_FAMILIES and that case returns the name, so the entry cannot be dropped without a red test.

describe("font families that ship with the platform are not fetched", () => {
  it("skips SFMono-Regular", () => {
    expect(firstResolvableFamily("SFMono-Regular, Menlo, monospace")).toBeNull();
  });

  it("skips Apple Color Emoji", () => {
    expect(firstResolvableFamily("Apple Color Emoji, Segoe UI Emoji, sans-serif")).toBeNull();
  });

  it("still resolves a real family that follows them in the stack", () => {
    expect(firstResolvableFamily("SFMono-Regular, Apple Color Emoji, Inter, monospace")).toBe("Inter");
  });

  it("builds a project that declares both in its CSS instead of stopping", async () => {
    const fixture = await startMediaEndpointFixture(
      "fonts-scan-system-families",
      {
        "resux.config.ts": 'export default { modules: ["resuxjs/fonts"] };',
        "assets/app.css": '.mono { font-family: SFMono-Regular, Menlo, monospace; } .emoji { font-family: "Apple Color Emoji", sans-serif; }',
      },
      { page },
    );
    try {
      const html = await (await fetch(fixture.base)).text();
      expect(html).toContain("hello");
      expect(html).not.toContain("@font-face");
    } finally {
      await fixture.close();
    }
  });
});
