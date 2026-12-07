import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, ref, renderApp } from "resuxjs/runtime";
import type { SetupContext } from "resuxjs/runtime";

// useSeoMeta's field list is flat. A nested object has no flat field to map to, so it used to be camel-cased
// into a tag name and stringified: <meta name="open-graph" content="[object Object]">. It is now rejected with a
// warning that names the flat fields instead. A scalar under an unknown key is still allowed on purpose: the
// index signature is what lets a page emit arbitrary og:, twitter: and fb: keys.

async function renderSeo(script: (ctx: SetupContext) => void): Promise<Array<Record<string, string>>> {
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
    template: [{ type: "element", tag: "ResuxPage", attrs: [], events: [], children: [] }]
  });
  const result = await renderApp({ app, page, route: { path: "/", params: {}, query: {} } });
  return (result.head.meta ?? []) as Array<Record<string, string>>;
}

function captureWarnings() {
  return vi.spyOn(console, "warn").mockImplementation(() => {});
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a nested SEO object is rejected with a warning that names the flat fields", () => {
  it("warns for openGraph and emits no tag for it", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      ctx.useSeoMeta({ openGraph: { title: "nested title" } } as never);
    });
    expect(meta).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("openGraph");
    expect(message).toContain("ogTitle");
    expect(message).toContain("[object Object]");
  });

  it("warns for twitter and names the twitter fields", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      ctx.useSeoMeta({ twitter: { card: "summary" } } as never);
    });
    expect(meta).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("twitterCard");
  });

  it("warns when a ref resolves to an object, because that renders the same wrong tag", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      const nested = ref({ title: "nested through a ref" });
      ctx.useSeoMeta({ customNested: nested } as never);
    });
    expect(meta).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("customNested");
  });

  it("warns once per key, not once per render", async () => {
    const warn = captureWarnings();
    await renderSeo((ctx) => {
      ctx.useSeoMeta({ onceOnly: { a: 1 }, onceOnlyAgain: { b: 2 } } as never);
    });
    await renderSeo((ctx) => {
      ctx.useSeoMeta({ onceOnly: { a: 1 } } as never);
    });
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe("every correct shape renders without a warning", () => {
  it("a plain value", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      ctx.useSeoMeta({ twitterCard: "summary_large_image" });
    });
    expect(meta).toEqual([{ name: "twitter:card", content: "summary_large_image" }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a ref holding a scalar", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      const description = ref("ref description");
      ctx.useSeoMeta({ description });
    });
    expect(meta).toEqual([{ name: "description", content: "ref description" }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a getter returning a scalar", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      ctx.useSeoMeta({ ogTitle: () => "getter title" });
    });
    expect(meta).toEqual([{ property: "og:title", content: "getter title" }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("an array of scalars in a ref", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      const keywords = ref(["alpha", "beta"]);
      ctx.useSeoMeta({ keywords });
    });
    expect(meta).toEqual([
      { name: "keywords", content: "alpha" },
      { name: "keywords", content: "beta" }
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a scalar under an unknown key, which the index signature allows", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      ctx.useSeoMeta({ "fb:custom": "value" } as never);
    });
    expect(meta).toEqual([{ name: "fb:custom", content: "value" }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a null field", async () => {
    const warn = captureWarnings();
    const meta = await renderSeo((ctx) => {
      const description = ref<string | null>(null);
      ctx.useSeoMeta({ description, author: "someone" });
    });
    expect(meta).toEqual([{ name: "author", content: "someone" }]);
    expect(warn).not.toHaveBeenCalled();
  });
});
