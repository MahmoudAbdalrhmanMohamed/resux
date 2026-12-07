import { describe, expect, it } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

/**
 * The video endpoint honours `f`/`format`, `q`/`quality` and `cache`/`c`. It has no resize, crop or fallback path, so a
 * reserved parameter it cannot honour is refused with a 400 that names it. Before this, such a request answered 200
 * with the source bytes unchanged, which claimed a transform that never happened.
 *
 * No ffmpeg is needed: every case here is decided before a transform is attempted, and the control request serves the
 * source bytes as they are.
 */
const SOURCE_BYTES = Buffer.from("resux video source placeholder bytes", "utf8");

let fixture: MediaEndpointFixture;

async function start(): Promise<MediaEndpointFixture> {
  if (!fixture) {
    fixture = await startMediaEndpointFixture("video-refusals", {
      "public/media/clip.mp4": SOURCE_BYTES,
    });
  }
  return fixture;
}

describe("video endpoint parameter refusals", () => {
  it("serves the source bytes when nothing is asked for", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/__resux/video?src=/media/clip.mp4`);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(SOURCE_BYTES);
  });

  it.each(["w=100", "width=100", "h=100", "height=100", "fit=cover", "mode=inside", "fallback=/media/other.mp4", "original=/media/clip.mp4"])(
    "refuses %s",
    async (query) => {
      const { base } = await start();
      const response = await fetch(`${base}/__resux/video?src=/media/clip.mp4&${query}`);
      const body = (await response.json()) as { error?: string };
      const parameter = query.split("=")[0];
      expect(response.status).toBe(400);
      expect(body.error).toBe(
        `Unsupported video parameter "${parameter}". Accepted parameters: src (or url), f (or format), q (or quality), cache (or c).`,
      );
    },
  );

  it("does not refuse the parameters it does honour", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/__resux/video?src=/media/clip.mp4&cache=1h`);
    expect(response.status).toBe(200);
  });
});
