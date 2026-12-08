import { describe, expect, it } from "vitest";
import { startMediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

const page = '<template><main class="page">hello</main></template>';

/**
 * These run a real build, so they check the behaviour a project sees: a family an app declares in its own CSS is
 * resolved during the build, and a family that cannot be fetched stops the build with a message a person can act on.
 */
describe("fonts module scanning during a build", () => {
  it("fails the build, naming the family and the file, when a declared family cannot be fetched", async () => {
    const build = startMediaEndpointFixture(
      "fonts-scan-missing",
      {
        "resux.config.ts": 'export default { modules: ["resuxjs/fonts"] };',
        "assets/app.css": '.brand { font-family: "NotARealFontFamilyXyz", sans-serif; }',
      },
      { page },
    );

    await expect(build).rejects.toThrow(/Cannot self-host the font family "NotARealFontFamilyXyz" used in assets\/app\.css:1/);
    await expect(build).rejects.toThrow(/fonts\.scan\.ignore/);
    await expect(build).rejects.toThrow(/provider: "local"/);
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
