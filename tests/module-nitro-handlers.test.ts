import { describe, expect, it } from "vitest";
import { assertUniqueModuleHandlers, withModuleHandlers } from "../src/nitro-handler-upgrade.js";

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

describe("withModuleHandlers on a config that cannot take the block", () => {
  it("returns the config unchanged for an inline handlers array, which the build turns into an error", () => {
    const inline = 'export default defineNitroConfig({ handlers: [{ route: "/**", handler: "./h.ts" }] });\n';
    const updated = withModuleHandlers(inline, [{ route: "/x", handler: "./x.mjs" }]);
    expect(updated).toBe(inline);
    expect(updated.includes("resux:module-handlers:start")).toBe(false);
  });
});

describe("assertUniqueModuleHandlers", () => {
  it("fails with the route and both handler files when two modules take the same route", () => {
    expect(() => assertUniqueModuleHandlers([
      { route: "/a", handler: "./one.mjs" },
      { route: "/a", handler: "./two.mjs" },
    ])).toThrow(/route \/a: \.\/one\.mjs and \.\/two\.mjs/);
  });

  it("allows the same route on different methods and different routes", () => {
    expect(() => assertUniqueModuleHandlers([
      { route: "/a", handler: "./one.mjs", method: "get" },
      { route: "/a", handler: "./two.mjs", method: "post" },
      { route: "/b", handler: "./three.mjs" },
    ])).not.toThrow();
  });
});
