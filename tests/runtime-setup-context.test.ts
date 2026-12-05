import { describe, expect, it } from "vitest";
import {
  defineComponent,
  renderApp,
  useRoute,
  useRuntimeConfig,
  type ComponentDefinition,
} from "resuxjs/runtime";

// These two are exported "so plain modules (shared composables, utilities imported by a page) can use them instead of
// relying on the auto-imported globals inside <script setup>". They have to work when called from a page's setup, and
// still throw when there is no setup or app at all, which is what the error message promises.

const page = (): ComponentDefinition => defineComponent({
  id: "m-setup-context",
  name: "SetupContextPage",
  file: "SetupContextPage.vue",
  handlers: [],
  async script(ctx) {
    const route = useRoute();
    const config = useRuntimeConfig() as { public?: { appName?: string } };
    return { path: ctx.ref(route.path), appName: ctx.ref(config.public?.appName ?? "") };
  },
  template: [
    { type: "interpolation", expression: "path.value", bindingId: "b0" },
    { type: "interpolation", expression: "appName.value", bindingId: "b1" },
  ],
});

describe("standalone useRoute and useRuntimeConfig", () => {
  it("read the route and the runtime config from a page's setup", async () => {
    const result = await renderApp({
      page: page(),
      route: { path: "/pricing", params: {}, query: {} },
      runtimeConfig: { public: { appName: "Acme" } },
    });
    expect(result.html).toContain("/pricing");
    expect(result.html).toContain("Acme");
  });

  it("still throw outside a setup, with the message they always gave", () => {
    expect(() => useRoute()).toThrow(/only available while executing a Resux setup or middleware context/);
    expect(() => useRuntimeConfig()).toThrow(/only available while executing a Resux setup or middleware context/);
  });
});
