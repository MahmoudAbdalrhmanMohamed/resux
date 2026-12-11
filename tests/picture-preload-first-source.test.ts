import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";

// A <picture> displays its first <source> the browser supports, so a priority picture has to preload that
// source. It used to preload the <img> fallback, which the browser then never used: both files downloaded
// and the preload bought nothing.
describe("ResuxPicture preload", () => {
  it("preloads the source the browser will display, not the img fallback", async () => {
    const page = defineComponent({
      id: "m-picture-preload",
      name: "PicturePreloadPage",
      file: "PicturePreloadPage.vue",
      handlers: [],
      async script() {
        return {};
      },
      template: [{
        type: "element",
        tag: "ResuxPicture",
        attrs: [
          { kind: "static", name: "src", value: "/images/hero.jpg" },
          { kind: "static", name: "alt", value: "Hero" },
          { kind: "static", name: "width", value: "400" },
          { kind: "static", name: "sizes", value: "100vw" },
          { kind: "static", name: "formats", value: "avif,webp" },
          { kind: "static", name: "priority", value: "true" }
        ],
        events: [],
        children: []
      }]
    });

    const result = await renderApp({
      page,
      route: { path: "/", params: {}, query: {} },
    });

    const preloads = (result.head.link ?? []).filter((link: any) => link.rel === "preload");
    expect(preloads).toHaveLength(1);
    const preload = preloads[0] as Record<string, string>;
    expect(preload.href).toContain("f=avif");
    expect(preload.type).toBe("image/avif");
    expect(preload.href).not.toContain("f=webp");
    expect(preload.imagesrcset ?? "").toContain("f=avif");
  });
});
