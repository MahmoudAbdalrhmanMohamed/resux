import { describe, expect, it, vi } from "vitest";
import { startMediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

const page = '<template><main class="page">hello</main></template>';

/**
 * These run a real build, so they check the behaviour a project sees: a family an app declares in its own CSS is
 * resolved during the build, a family the provider serves but cannot deliver stops the build with a message a person
 * can act on, and a family no provider has is left to the browser with a warning that names it.
 */
describe("fonts module scanning during a build", () => {
  it("builds a project that names a family no provider has, and warns naming the family and the file", async () => {
    // This used to reject the build. A family no configured provider serves cannot be self-hosted by anyone, so the
    // page simply falls back to a system font for that name; the build now says so and carries on. The warning is the
    // guard for the trade: it names the family, the file and the line, and says a misspelling falls back the same way.
    const warnings: string[] = [];
    const logged: string[] = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((message: unknown) => {
      warnings.push(String(message));
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    try {
      const fixture = await startMediaEndpointFixture(
        "fonts-scan-missing",
        {
          "resux.config.ts": 'export default { modules: ["resuxjs/fonts"] };',
          "assets/app.css": '.brand { font-family: "NotARealFontFamilyXyz", sans-serif; }',
        },
        { page },
      );
      try {
        const html = await (await fetch(fixture.base)).text();
        expect(html).toContain("hello");
        expect(html).not.toContain("@font-face");
        // No runtime stylesheet link either: asking a provider for a family it does not have cannot succeed.
        expect(html).not.toContain("NotARealFontFamilyXyz");
        expect((await fetch(`${fixture.base}/_resux/fonts/fonts.json`)).status).toBe(404);
      } finally {
        await fixture.close();
      }
      const said = warnings.join("\n");
      expect(said).toContain('Left the font family "NotARealFontFamilyXyz" to the browser');
      expect(said).toContain("assets/app.css:1");
      expect(said).toContain("misspelled family name falls back the same way");
      expect(logged.join("\n")).toContain('left a family to the browser: "NotARealFontFamilyXyz"');
    } finally {
      warnSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("builds when the family is in scan.ignore, and emits no font files", async () => {
    const fixture = await startMediaEndpointFixture(
      "fonts-scan-ignored",
      {
        "resux.config.ts": 'export default { modules: [["resuxjs/fonts", { scan: { ignore: ["NotARealFontFamilyXyz"] } }]] };',
        "assets/app.css": '.brand { font-family: "NotARealFontFamilyXyz", sans-serif; }',
      },
      { page },
    );
    try {
      const html = await (await fetch(fixture.base)).text();
      expect(html).not.toContain("@font-face");
      expect((await fetch(`${fixture.base}/_resux/fonts/fonts.json`)).status).toBe(404);
    } finally {
      await fixture.close();
    }
  });
});
