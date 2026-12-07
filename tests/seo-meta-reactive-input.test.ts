import { describe, expect, it } from "vitest";
import { computed, defineComponent, ref, renderApp, renderDocument } from "resuxjs/runtime";
import type { SetupContext } from "resuxjs/runtime";

// useSeoMeta takes the same value shapes as useHead: a plain value, a ref, or a getter. Before this, SeoMetaInput
// only accepted plain values, so a ref that reached the tag builder was stringified into the rendered meta tag:
// <meta name="description" content="[object Object]"> with a 200 and no error.

async function renderSeo(script: (ctx: SetupContext) => void): Promise<{ meta: Array<Record<string, string>>; html: string }> {
  const page = defineComponent({
    id: "page",
    name: "IndexPage",
    file: "pages/index.vue",
    handlers: [],
    async script(ctx) {
      script(ctx);
      return {};
    },
    template: []
  });
  const app = defineComponent({
    id: "app",
    name: "App",
    file: "app.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [
      {
        type: "element",
        tag: "ResuxPage",
        attrs: [],
        events: [],
        children: []
      }
    ]
  });
  const result = await renderApp({
    app,
    page,
    route: { path: "/", params: {}, query: {} }
  });
  return { meta: (result.head.meta ?? []) as Array<Record<string, string>>, html: renderDocument(result) };
}

describe("useSeoMeta accepts refs, getters and plain values", () => {
  it("renders a ref description as its value", async () => {
    const { meta, html } = await renderSeo((ctx) => {
      const description = ref("ref description");
      ctx.useSeoMeta({ description });
    });
    expect(meta).toEqual([{ name: "description", content: "ref description" }]);
    expect(html).toContain('content="ref description"');
    expect(html).not.toContain("[object Object]");
  });

  it("renders a getter ogTitle as its value", async () => {
    const { meta } = await renderSeo((ctx) => {
      ctx.useSeoMeta({ ogTitle: () => "getter title" });
    });
    expect(meta).toEqual([{ property: "og:title", content: "getter title" }]);
  });

  it("renders a computed twitterDescription as its value", async () => {
    const { meta } = await renderSeo((ctx) => {
      const source = ref("computed description");
      ctx.useSeoMeta({ twitterDescription: computed(() => source.value) });
    });
    expect(meta).toEqual([{ name: "twitter:description", content: "computed description" }]);
  });

  it("still renders a plain value", async () => {
    const { meta } = await renderSeo((ctx) => {
      ctx.useSeoMeta({ twitterCard: "summary_large_image" });
    });
    expect(meta).toEqual([{ name: "twitter:card", content: "summary_large_image" }]);
  });

  it("renders a ref holding an array as one tag per entry", async () => {
    const { meta } = await renderSeo((ctx) => {
      const keywords = ref(["alpha", "beta"]);
      ctx.useSeoMeta({ keywords });
    });
    expect(meta).toEqual([
      { name: "keywords", content: "alpha" },
      { name: "keywords", content: "beta" }
    ]);
  });

  it("renders a ref title as the document title", async () => {
    const { html } = await renderSeo((ctx) => {
      const title = ref("ref title");
      ctx.useSeoMeta({ title });
    });
    expect(html).toContain("<title>ref title</title>");
  });

  it("keeps a null field out of the output", async () => {
    const { meta } = await renderSeo((ctx) => {
      const description = ref<string | null>(null);
      ctx.useSeoMeta({ description, author: "someone" });
    });
    expect(meta).toEqual([{ name: "author", content: "someone" }]);
  });
});
