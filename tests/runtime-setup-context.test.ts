import { describe, expect, it } from "vitest";
import {
  defineComponent,
  renderApp,
  renderDocument,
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

describe("canonical and alternate links in the head", () => {
  const pageWith = (links: Array<Record<string, string>>) => defineComponent({
    id: "m-head-links",
    name: "HeadLinksPage",
    file: "HeadLinksPage.vue",
    handlers: [],
    async script(ctx) {
      ctx.useHead({ link: links });
      return {};
    },
    template: [{ type: "text", value: "ok" }],
  });

  it("keeps exactly one canonical, the last one contributed", async () => {
    const result = await renderApp({
      page: pageWith([{ rel: "canonical", href: "https://example.com/from-page" }]),
      route: { path: "/pricing", params: {}, query: {} },
      appHead: { link: [{ rel: "canonical", href: "https://example.com/from-app" }] },
    });
    const head = renderDocument(result, "T");
    expect((head.match(/rel="canonical"/g) ?? [])).toHaveLength(1);
    expect(head).toContain("https://example.com/from-page");
    expect(head).not.toContain("https://example.com/from-app");
  });

  it("keeps one alternate per language even when two writers disagree about the url", async () => {
    const result = await renderApp({
      page: pageWith([{ rel: "alternate", hreflang: "ar", href: "https://example.com/ar/" }]),
      route: { path: "/", params: {}, query: {} },
      appHead: { link: [{ rel: "alternate", hreflang: "ar", href: "https://example.com/ar" }] },
    });
    const head = renderDocument(result, "T");
    expect((head.match(/hreflang="ar"/g) ?? [])).toHaveLength(1);
    expect(head).toContain("https://example.com/ar/");
    expect(head).not.toContain('href="https://example.com/ar"');
  });

  it("keeps one alternate per language and url, and leaves unrelated links alone", async () => {
    const alternates = [
      { rel: "alternate", hreflang: "ar", href: "https://example.com/ar" },
      { rel: "alternate", hreflang: "en", href: "https://example.com/" },
    ];
    const result = await renderApp({
      page: pageWith([...alternates, { rel: "stylesheet", href: "/a.css" }]),
      route: { path: "/", params: {}, query: {} },
      appHead: { link: alternates },
    });
    const head = renderDocument(result, "T");
    expect((head.match(/hreflang=/g) ?? [])).toHaveLength(2);
    expect((head.match(/rel="stylesheet"/g) ?? [])).toHaveLength(1);
  });
});
