import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  defineComponent,
  getBuiltinFrameworkStyleSource,
  getClientRuntimeSource,
  getVideoStyleSource,
  renderApp,
  renderDocument,
} from "resuxjs/runtime";
import { getBuiltinStyleCspHash, getVideoStyleCspHash } from "../src/runtime/resume-csp.js";

const VIDEO_RULE = '[data-rx-video-shell="true"]';

function plainPage() {
  return defineComponent({
    id: "m-no-video",
    name: "NoVideoPage",
    file: "NoVideoPage.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [{ type: "element", tag: "p", attrs: [], events: [], children: [] }],
  });
}

function videoPage() {
  return defineComponent({
    id: "m-with-video",
    name: "WithVideoPage",
    file: "WithVideoPage.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [
      {
        type: "element",
        tag: "ResuxVideo",
        attrs: [
          { kind: "static", name: "src", value: "/media-test/videos/sample-video.mp4" },
          { kind: "static", name: "controls", value: "true" },
        ],
        events: [],
        children: [],
      },
    ],
  });
}

function styleTagsWith(html: string, marker: string): string[] {
  const tags = html.match(/<style[^>]*>[\s\S]*?<\/style>/g) ?? [];
  return tags.filter((tag) => tag.includes(marker));
}

describe("the video stylesheet is emitted only on pages that render a video", () => {
  it("keeps the video rules out of the built-in style every page carries", () => {
    const css = getBuiltinFrameworkStyleSource();
    expect(css).toContain("[data-rx-block]");
    expect(css).not.toContain(VIDEO_RULE);
    expect(css).not.toContain(".resux-video");
  });

  it("a page without a video carries no video rules anywhere in its head", async () => {
    const result = await renderApp({ page: plainPage(), route: { path: "/plain", params: {}, query: {} } });
    const html = renderDocument(result, "Plain");
    expect(html).toContain("display: contents");
    expect(html).not.toContain(VIDEO_RULE);
    expect(html).not.toContain('data-rx-video-css');
  });

  it("a page that renders a ResuxVideo carries the video rules once, in the head", async () => {
    const result = await renderApp({ page: videoPage(), route: { path: "/video", params: {}, query: {} } });
    const html = renderDocument(result, "Video");
    const videoTags = styleTagsWith(html, 'data-rx-video-css="true"');
    expect(videoTags).toHaveLength(1);
    expect(videoTags[0]).toContain(VIDEO_RULE);
    const baseStyles = (html.match(/<style[^>]*>[\s\S]*?<\/style>/g) ?? []).filter((tag) => !tag.includes('data-rx-video-css'));
    expect(baseStyles.join("")).not.toContain(VIDEO_RULE);
    expect(html).toContain("display: contents");
  });

  it("the video rules keep their own CSP hash, separate from the built-in style", () => {
    const expected = `'sha256-${createHash("sha256").update(getVideoStyleSource(), "utf8").digest("base64")}'`;
    expect(getVideoStyleCspHash()).toBe(expected);
    expect(getVideoStyleCspHash()).not.toBe(getBuiltinStyleCspHash());
  });

  it("the route payload carries the video rules so a client-side navigation can inject them", async () => {
    const videoResult = await renderApp({ page: videoPage(), route: { path: "/video", params: {}, query: {} } });
    expect(String(videoResult.payload.videoCss)).toContain(VIDEO_RULE);
    const plainResult = await renderApp({ page: plainPage(), route: { path: "/plain", params: {}, query: {} } });
    expect(plainResult.payload.videoCss).toBeUndefined();
    expect(getClientRuntimeSource()).toContain("ensureRouteVideoStyles");
    expect(getClientRuntimeSource()).toContain("data-rx-video-css");
  });

  it("the document's own payload does not repeat the stylesheet it already carries inline", async () => {
    const result = await renderApp({ page: videoPage(), route: { path: "/video", params: {}, query: {} } });
    const html = renderDocument(result, "Video");
    const payloadMatch = /<script type="application\/json" id="__rx_payload"[^>]*>([\s\S]*?)<\/script>/.exec(html);
    expect(payloadMatch).not.toBeNull();
    expect(payloadMatch?.[1] ?? "").not.toContain(VIDEO_RULE);
  });

  it("injects the player's stylesheet before the route swap, not after it", () => {
    const source = readFileSync(new URL("../src/runtime/client-source/part-05.ts", import.meta.url), "utf8");
    const injectIndex = source.indexOf("ensureRouteVideoStyles(nextPayload");
    const swapIndex = source.indexOf("preserved=replaceRouteHtml(root,result.html,preserveLayout)");
    expect(swapIndex).toBeGreaterThan(-1);
    expect(injectIndex).toBeGreaterThan(-1);
    expect(injectIndex).toBeLessThan(swapIndex);
  });
});
