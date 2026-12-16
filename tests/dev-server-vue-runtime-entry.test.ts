import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { createDevResolveAlias } from "../src/cli.js";

const requireFromHere = createRequire(import.meta.url);

// `resux dev` compiles the client with a vite dev server instead of the production bundler, so its `vue` alias has to
// pick the same entry the production client build and the island build pick. `require.resolve("vue")` answers with the
// CommonJS build that carries the template compiler: the dev client would ship the compiler, and a component that
// renders from a runtime `template` string would work in dev and fail in the production client, which aliases the
// runtime-only ESM entry.

describe("dev server vue alias", () => {
  it("resolves vue to the runtime-only ESM entry the production build uses", () => {
    const alias = createDevResolveAlias("/tmp/resux-dev-app", "/tmp/resux-dev-app/.resux");

    expect(alias.vue).toBe(requireFromHere.resolve("vue/dist/vue.runtime.esm-bundler.js"));
    expect(alias.vue).not.toBe(requireFromHere.resolve("vue"));
  });

  it("keeps the client runtime and app aliases the dev server needs", () => {
    const alias = createDevResolveAlias("/tmp/resux-dev-app", "/tmp/resux-dev-app/.resux");

    expect(alias["/__resux/runtime-client.mjs"]).toBe("/tmp/resux-dev-app/.resux/vite-client/runtime-client.mjs");
    expect(alias["@"]).toBe("/tmp/resux-dev-app");
    expect(alias["~"]).toBe("/tmp/resux-dev-app");
  });
});
