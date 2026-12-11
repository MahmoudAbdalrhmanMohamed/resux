import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";

// Three components reading the same document is one document, not three. The dedupe that exists today is keyed inside
// one component's setup, so each component starts its own request and a page with three readers hits the API three
// times. Measured on the idea-store port against a rate-limited API: 25 /settings calls in nine page loads, then 429s
// and the components that lost the race falling back to defaults.
const KEY = Symbol.for("resux.localFetch");
const globals = globalThis as Record<symbol, unknown>;

afterEach(() => {
  delete globals[KEY];
});

function reader(id: string) {
  return defineComponent({
    id,
    name: id,
    file: `${id}.vue`,
    handlers: [],
    async script(ctx: any) {
      const { data } = await ctx.useFetch("/api/settings");
      return { settings: data };
    },
    template: [
      { type: "interpolation", expression: "settings.value ? settings.value.name : 'none'", bindingId: "b0" },
    ],
  });
}

const readers = { ReaderA: reader("m-reader-a"), ReaderB: reader("m-reader-b"), ReaderC: reader("m-reader-c") };

const page = defineComponent({
  id: "m-dedupe-page",
  name: "DedupePage",
  file: "DedupePage.vue",
  handlers: [],
  script: () => ({}),
  template: ["ReaderA", "ReaderB", "ReaderC"].map((tag) => ({
    type: "element",
    tag,
    attrs: [],
    events: [],
    children: [],
  })),
});

describe("components reading one document in one render", () => {
  it("make one request, not one per component", async () => {
    const calls: string[] = [];
    globals[KEY] = async (input: string) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ name: "shared" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const result = await renderApp({
      page,
      components: readers as never,
      route: { path: "/", params: {}, query: {}, origin: "http://localhost:1" },
    });

    expect(calls).toEqual(["/api/settings"]);
    expect(result.html).toContain("shared");
  });
});
