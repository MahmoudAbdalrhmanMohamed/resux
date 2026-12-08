import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";
import { script } from "./helpers/runtime-fixtures.js";

function video(name: string, strategy: string) {
  return {
    type: "element" as const,
    tag: "ResuxVideo",
    attrs: [
      { kind: "static" as const, name: "src", value: `/videos/${name}.mp4` },
      { kind: "static" as const, name: "load-strategy", value: strategy },
    ],
    events: [],
    children: [],
  };
}

async function renderVideos() {
  const page = defineComponent({
    id: "m-video-strategy",
    name: "VideoStrategyPage",
    file: "VideoStrategyPage.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [
      {
        type: "element",
        tag: "main",
        attrs: [],
        events: [],
        children: [video("eager", "eager"), video("lazy", "lazy"), video("visible", "visible"), video("ready", "page-ready")],
      },
    ],
  });

  const result = await renderApp({
    page,
    route: { path: "/video", params: {}, query: {} },
  });
  return result.html;
}

describe("ResuxVideo load-strategy", () => {
  it("selects the loading behaviour the strategy names", async () => {
    const html = await renderVideos();

    // eager: the source is in the markup.
    expect(html).toContain('src="/videos/eager.mp4"');
    expect(html).not.toContain('data-rx-lazy-src="/videos/eager.mp4"');

    // lazy and visible: the source is withheld for the runtime.
    expect(html).toContain('data-rx-lazy-src="/videos/lazy.mp4"');
    expect(html).toContain('data-rx-lazy-src="/videos/visible.mp4"');

    // page-ready: withheld and deferred until the page is ready.
    expect(html).toContain('data-rx-lazy-src="/videos/ready.mp4"');
    expect(html).toContain('data-rx-video-defer-ready="true"');
  }, 30000);

  it("lets an explicit prop win over the strategy", async () => {
    const page = defineComponent({
      id: "m-video-precedence",
      name: "VideoPrecedencePage",
      file: "VideoPrecedencePage.vue",
      handlers: [],
      async script() {
        return {};
      },
      template: [
        {
          type: "element",
          tag: "main",
          attrs: [],
          events: [],
          children: [
            {
              type: "element" as const,
              tag: "ResuxVideo",
              attrs: [
                { kind: "static" as const, name: "src", value: "/videos/override.mp4" },
                { kind: "static" as const, name: "load-strategy", value: "eager" },
                { kind: "static" as const, name: "loading", value: "lazy" },
              ],
              events: [],
              children: [],
            },
          ],
        },
      ],
    });
    const result = await renderApp({ page, route: { path: "/video", params: {}, query: {} } });
    expect(result.html).toContain('data-rx-lazy-src="/videos/override.mp4"');
  }, 30000);
});
