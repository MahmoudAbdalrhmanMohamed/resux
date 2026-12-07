import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

/**
 * The video paths follow the same cache rule as images: an explicit `cache` value is honoured on both the transform
 * path and the generated path, `false`/`0`/`off` mean do not cache, and absent keeps the path default.
 *
 * A real video transform needs ffmpeg, and the CI runners do not install it (spawnSync ffmpeg ENOENT). The file skips
 * itself there instead of asserting less; run it locally, or on a runner with ffmpeg, to exercise the matrix.
 */
const ffmpegBinary = process.env.RESUX_FFMPEG_PATH || process.env.FFMPEG_PATH || "ffmpeg";

function hasFfmpeg(): boolean {
  const probe = spawnSync(ffmpegBinary, ["-version"], { stdio: "ignore" });
  return probe.status === 0;
}

let fixture: MediaEndpointFixture;

function makeMp4(): Buffer {
  const dir = mkdtempSync(path.join(os.tmpdir(), "resux-video-fixture-"));
  const target = path.join(dir, "clip.mp4");
  try {
    execFileSync(
      ffmpegBinary,
      ["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=0.3:size=32x32:rate=10", "-pix_fmt", "yuv420p", "-y", target],
      { stdio: "pipe" },
    );
    return readFileSync(target);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The generated video URL is `/_resux/generated/videos/<fnv1a(src=/media/clip.mp4&f=webm&q=N)>.webm`, the rule the
 * renderer uses to build it. The endpoint recomputes the name and answers 404 with "Generated video URL is not valid
 * for the provided transform." when it does not match, so a drift in that rule shows up here as a 404.
 */
function fnv1a(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const ffmpegReady = hasFfmpeg();
if (!ffmpegReady && process.env.RESUX_REQUIRE_FFMPEG === "1") {
  // CI sets RESUX_REQUIRE_FFMPEG=1 and installs ffmpeg, so a missing binary is a broken job, not a reason to skip:
  // a matrix that skips in CI leaves the video path unverified while the PR reads green.
  throw new Error("ffmpeg is required for the video cache matrix (RESUX_REQUIRE_FFMPEG=1) and was not found.");
}

describe.skipIf(!ffmpegReady)("video cache control", () => {
  beforeAll(async () => {
    fixture = await startMediaEndpointFixture("video-cache", {
      "public/media/clip.mp4": makeMp4(),
      "public/_resux/generated/videos/.keep": "",
    });
  }, 60_000);

  afterAll(async () => {
    await fixture.close();
  });

  const transformUrl = (cache?: string): string =>
    `${fixture.base}/__resux/video?src=%2Fmedia%2Fclip.mp4&f=webm${cache === undefined ? "" : `&c=${encodeURIComponent(cache)}`}`;

  const generatedUrl = (cache: string | undefined, quality: number): string => {
    const digest = fnv1a(`src=/media/clip.mp4&f=webm&q=${quality}`);
    const query = new URLSearchParams({ src: "/media/clip.mp4", f: "webm", q: String(quality) });
    if (cache !== undefined) {
      query.set("c", cache);
    }
    return `${fixture.base}/_resux/generated/videos/${digest}.webm?${query.toString()}`;
  };

  const honoured: Array<[string, string]> = [
    ["false", "no-store"],
    ["0", "no-store"],
    ["off", "no-store"],
    ["3600", "public, max-age=3600"],
    ["7d", "public, max-age=604800"],
    ["12h", "public, max-age=43200"],
  ];

  for (const [value, header] of honoured) {
    it(`honours c=${value} on the video transform path`, async () => {
      const response = await fetch(transformUrl(value));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe(header);
    }, 30_000);
  }

  it("keeps the one-year immutable default on the video transform path when c is absent", async () => {
    const response = await fetch(transformUrl());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  }, 30_000);

  it("honours c=false on the generated video path", async () => {
    const response = await fetch(generatedUrl("false", 240));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-resux-cache")).toBe("bypass");
  }, 30_000);

  it("honours c=3600 on the generated video path", async () => {
    const response = await fetch(generatedUrl("3600", 480));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("x-resux-cache")).toBe("miss");
  }, 30_000);

  it("honours c=7d on the generated video path", async () => {
    const response = await fetch(generatedUrl("7d", 720));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=604800");
    expect(response.headers.get("x-resux-cache")).toBe("miss");
  }, 30_000);

  it("answers a hit with a longer lifetime when the second request asks for one", async () => {
    const first = await fetch(generatedUrl("3600", 144));
    expect(first.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(first.headers.get("x-resux-cache")).toBe("miss");

    const second = await fetch(generatedUrl("7d", 144));
    expect(second.status).toBe(200);
    expect(second.headers.get("x-resux-cache")).toBe("hit");
    expect(second.headers.get("cache-control")).toBe("public, max-age=604800");
  }, 30_000);

  it("answers a hit with a shorter lifetime when the second request asks for one", async () => {
    const first = await fetch(generatedUrl("7d", 288));
    expect(first.headers.get("cache-control")).toBe("public, max-age=604800");
    expect(first.headers.get("x-resux-cache")).toBe("miss");

    const second = await fetch(generatedUrl("3600", 288));
    expect(second.status).toBe(200);
    expect(second.headers.get("x-resux-cache")).toBe("hit");
    expect(second.headers.get("cache-control")).toBe("public, max-age=3600");
  }, 30_000);

  it("keeps the no-store bypass default on the generated video path when c is absent", async () => {
    const response = await fetch(generatedUrl(undefined, 960));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-resux-cache")).toBe("bypass");
  }, 30_000);
});
