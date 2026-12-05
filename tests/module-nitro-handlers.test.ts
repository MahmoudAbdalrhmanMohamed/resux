import { describe, expect, it } from "vitest";
import { withModuleHandlers } from "../src/nitro-handler-upgrade.js";

// A module can only reach Nitro routes through nitro.config.ts, so the managed block there has to survive repeated
// builds: added once, replaced on the next build, and removed when the module that contributed it is gone.

const config = `export default defineNitroConfig({
  handlers: [
    {
      route: "/**",
      handler: "./.resux-nitro/handler.ts"
    }
  ]
});
`;

describe("withModuleHandlers", () => {
  it("puts module handlers ahead of the Resux catch-all", () => {
    const updated = withModuleHandlers(config, [{ route: "/llms-full.txt", handler: "./.resux-nitro/modules/aeo.mjs" }]);
    expect(updated.indexOf("/llms-full.txt")).toBeLessThan(updated.indexOf('"/**"'));
    expect(updated).toContain("// resux:module-handlers:start");
    expect(updated).toContain('"handler":"./.resux-nitro/modules/aeo.mjs"');
  });

  it("replaces the block instead of appending to it", () => {
    const once = withModuleHandlers(config, [{ route: "/llms-full.txt", handler: "./.resux-nitro/modules/aeo.mjs" }]);
    const twice = withModuleHandlers(once, [{ route: "/llms-full.txt", handler: "./.resux-nitro/modules/aeo.mjs" }]);
    expect(twice).toBe(once);
    expect((twice.match(/module-handlers:start/g) ?? [])).toHaveLength(1);
  });

  it("drops the block when no module contributes a handler", () => {
    const once = withModuleHandlers(config, [{ route: "/llms-full.txt", handler: "./.resux-nitro/modules/aeo.mjs" }]);
    const cleared = withModuleHandlers(once, []);
    expect(cleared).not.toContain("module-handlers");
    expect(cleared).toBe(config);
  });

  it("leaves a config with no handlers array alone", () => {
    const source = "export default defineNitroConfig({\n  routeRules: {}\n});\n";
    expect(withModuleHandlers(source, [{ route: "/x", handler: "./x.mjs" }])).toBe(source);
  });
});
