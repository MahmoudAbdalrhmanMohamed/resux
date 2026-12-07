import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, renderDocument } from "resuxjs/runtime";

// An empty or undefined source still builds a URL, with an empty src, so the page renders an image that cannot
// load and nothing says why. The builder now warns once per process and keeps emitting the same URL.

async function renderImage(srcLiteral: string): Promise<string> {
  const page = defineComponent({
    id: "page",
    name: "IndexPage",
    file: "pages/index.vue",
    handlers: [],
    async script(ctx) {
      const build = ctx.useResuxImage();
      return { url: build(srcLiteral) };
    },
    template: [
      {
        type: "element",
        tag: "h1",
        attrs: [],
        events: [],
        children: [{ type: "interpolation", expression: "url", bindingId: "b0" } as never]
      }
    ]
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
  return renderDocument(result);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a real image source renders without a warning", () => {
  it("a plain path", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await renderImage("/hero.webp");
    expect(html).toContain("hero.webp");
    expect(warn).not.toHaveBeenCalled();
  });

  it("a path with a query string", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await renderImage("/hero.webp?v=2");
    expect(html).toContain("hero.webp");
    expect(warn).not.toHaveBeenCalled();
  });
});

// These run last on purpose: the warning is once per process, so the flag is set by the first one and the second
// test asserts that it stays quiet.
describe("an empty image source warns once and keeps the emitted URL", () => {
  it("an empty string warns and still returns a URL with an empty src", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await renderImage("");
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain("useResuxImage()");
    expect(message).toContain('received ""');
    expect(message).toContain("empty src");
    expect(html).toContain("src=");
  });

  it("does not warn a second time for another empty source", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html = await renderImage("");
    expect(warn).not.toHaveBeenCalled();
    expect(html).toContain("src=");
  });
});
