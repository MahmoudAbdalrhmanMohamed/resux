import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compileVueSource, setCompileVideoTransforms } from "../src/compiler/index.js";
import { resetTranscoderCache } from "../src/media/transcoder.js";

// A `qualities` list is served by /__resux/video, which is a real ffmpeg transcode. With no ffmpeg the endpoint answers
// 501 for every quality and the element sits at readyState 0 with no media error, which reads as a broken video rather
// than a missing tool. The build says so instead, once per file, and only when the transform is this machine's job.
function compile(template: string, file = "VideoProbe.vue"): string {
  const source = `<script setup lang="ts">\nconst clip = "/media/clip.mp4";\n</script>\n<template>${template}</template>`;
  return compileVueSource(source, { file, id: "c0", name: "VideoProbe" }).serverSource;
}

const warnings = (): string[] => vi.mocked(console.warn).mock.calls.map((call) => call.join(" "));

const originalPath = process.env.PATH;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  resetTranscoderCache();
  setCompileVideoTransforms(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env.PATH = originalPath;
  resetTranscoderCache();
  setCompileVideoTransforms(null);
});

describe("a quality list with no transcoder on the machine", () => {
  it("warns at build time, naming what will not play", () => {
    process.env.PATH = "";
    resetTranscoderCache();
    compile('<ResuxVideo :src="clip" :qualities="[360, 720]" />');
    const text = warnings().join("\n");
    expect(text).toContain("/__resux/video");
    expect(text).toContain("501");
    expect(text).toContain("VideoProbe.vue");
  });

  it("warns once per file, not once per element", () => {
    process.env.PATH = "";
    resetTranscoderCache();
    compile('<ResuxVideo :src="clip" :qualities="[360, 720]" /><ResuxVideo :src="clip" :qualities="[480]" />', "OncePerFile.vue");
    expect(warnings().filter((line) => line.includes("501"))).toHaveLength(1);
  });

  it("says nothing when a transcoder is on PATH", () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "resux-ffmpeg-"));
    const binary = path.join(directory, "ffmpeg");
    writeFileSync(binary, "#!/bin/sh\nexit 0\n");
    chmodSync(binary, 0o755);
    process.env.PATH = directory;
    resetTranscoderCache();
    try {
      compile('<ResuxVideo :src="clip" :qualities="[360, 720]" />', "WithFfmpeg.vue");
      expect(warnings().join("\n")).not.toContain("501");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("says nothing when the transform is served from a configured baseURL", () => {
    process.env.PATH = "";
    resetTranscoderCache();
    setCompileVideoTransforms({ baseURL: "https://media.example.com/video" });
    compile('<ResuxVideo :src="clip" :qualities="[360, 720]" />', "RemoteTransform.vue");
    expect(warnings().join("\n")).not.toContain("501");
  });

  it("says nothing for a video that declares no qualities", () => {
    process.env.PATH = "";
    resetTranscoderCache();
    compile('<ResuxVideo :src="clip" />', "PlainVideo.vue");
    expect(warnings().join("\n")).not.toContain("501");
  });
});
