import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";

// The compiler checks a literal quality and format and fails the build. A bound value is the normal way to drive these
// from config or a route param, and it is the path most likely to carry a bad value - so the renderer applies the same
// rule instead of clamping the quality or dropping the format. docs/media/video.md: an out-of-range quality is refused
// "rather than being clamped", and an unsupported format is refused "instead of serving MP4 bytes as if the conversion
// had happened".

async function renderBound(prop: string, bound: unknown) {
  const page = defineComponent({
    id: "m-video-bound",
    name: "VideoBoundPage",
    file: "VideoBoundPage.vue",
    handlers: [],
    async script() {
      return { bound };
    },
    template: [
      { type: "element", tag: "main", attrs: [], events: [], children: [
        { type: "element", tag: "ResuxVideo", attrs: [
          { kind: "static", name: "src", value: "/media/clip.mp4" },
          { kind: "static", name: "width", value: "640" },
          { kind: "static", name: "height", value: "360" },
          { kind: "binding", name: prop, value: "bound" },
        ], events: [], children: [] },
      ] },
    ],
  });
  return renderApp({ page, route: { path: "/", params: {}, query: {} } });
}

describe("a bound video transform value is refused, not clamped or dropped", () => {
  it("refuses a bound quality below the range", async () => {
    await expect(renderBound("quality", 100)).rejects.toThrow(/Video quality 100 is out of range \(144-4320\)\./);
  });

  it("refuses a bound quality below the minimum by one", async () => {
    await expect(renderBound("quality", 143)).rejects.toThrow(/Video quality 143 is out of range \(144-4320\)\./);
  });

  it("refuses a bound quality above the range", async () => {
    await expect(renderBound("quality", 5000)).rejects.toThrow(/Video quality 5000 is out of range \(144-4320\)\./);
  });

  it("refuses a bound format the runtime does not convert to", async () => {
    await expect(renderBound("format", "avi")).rejects.toThrow(/Unsupported video format "avi"\. Available formats: mp4, webm\./);
  });

  it("refuses a second bound format the runtime does not convert to", async () => {
    await expect(renderBound("format", "mkv")).rejects.toThrow(/Unsupported video format "mkv"\. Available formats: mp4, webm\./);
  });

  it("still renders a bound quality that is in range", async () => {
    const { html } = await renderBound("quality", 720);
    expect(html).toContain("720");
  });
});
