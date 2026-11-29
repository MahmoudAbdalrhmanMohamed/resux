import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";

const KEY = Symbol.for("resux.localFetch");
const globals = globalThis as Record<symbol, unknown>;

afterEach(() => {
  delete globals[KEY];
});

function apiPage() {
  return defineComponent({
    id: "m-local-api",
    name: "LocalApiPage",
    file: "LocalApiPage.vue",
    handlers: [],
    async script(ctx) {
      const { data, error } = await ctx.useAsyncData("test", () => ctx.$fetch("/api/test?x=1"));
      return { data, error };
    },
    template: [{ type: "interpolation", expression: "data.value ? data.value.message : 'none'", bindingId: "b0" }]
  });
}

describe("server-side relative /api fetch uses the in-process handler when one is registered", () => {
  it("calls the registered local fetch and never touches the network", async () => {
    const localCalls: string[] = [];
    globals[KEY] = async (input: string) => {
      localCalls.push(input);
      return new Response(JSON.stringify({ message: "from-local" }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    try {
      const result = await renderApp({ page: apiPage(), route: { path: "/", params: {}, query: {}, origin: "http://localhost:1" } });
      expect(localCalls).toEqual(["/api/test?x=1"]);
      expect(result.html).toContain("from-local");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps non-/api URLs on the network fetch", async () => {
    globals[KEY] = async () => {
      throw new Error("local fetch must not be used");
    };
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ message: "net" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const page = defineComponent({
        id: "m-net-api",
        name: "NetApiPage",
        file: "NetApiPage.vue",
        handlers: [],
        async script(ctx) {
          const { data } = await ctx.useAsyncData("t", () => ctx.$fetch("https://example.test/other"));
          return { data };
        },
        template: [{ type: "interpolation", expression: "data.value.message", bindingId: "b0" }]
      });
      const result = await renderApp({ page, route: { path: "/", params: {}, query: {} } });
      expect(urls).toEqual(["https://example.test/other"]);
      expect(result.html).toContain("net");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
