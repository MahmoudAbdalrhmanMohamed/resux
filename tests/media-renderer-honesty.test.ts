import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** Builds a throwaway app whose single page carries the given markup. */
async function buildPage(name: string, template: string): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-${name}-`));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name, type: "module" }));
  await writeFile(path.join(root, "pages/index.vue"), `<template>${template}</template>`);
  await buildProject(root);
}

const image = (attributes: string) =>
  `<main><ResuxImg src="/img/source.png" alt="a" ${attributes} /></main>`;

it("fails the build on an image format that can never work", async () => {
  await expect(buildPage("bad-format", image('format="tiff"'))).rejects.toThrow(
    '[resux] Unsupported image format "tiff". Available formats: webp, avif, png, jpeg, gif.',
  );
});

it("fails the build on an unknown fit", async () => {
  await expect(buildPage("bad-fit", image('fit="coverr"'))).rejects.toThrow(
    '[resux] Unsupported fit "coverr". Available fits: cover, contain, fill, inside, outside.',
  );
});

it("fails the build on a width above the accepted range", async () => {
  await expect(buildPage("bad-width", image('width="99999"'))).rejects.toThrow(
    "[resux] Image width 99999 is out of range (1-8192).",
  );
});

it("fails the build on a quality outside the accepted range", async () => {
  await expect(buildPage("bad-quality", image('quality="150"'))).rejects.toThrow(
    "[resux] Image quality 150 is out of range (1-100).",
  );
});

it("fails the build on a width that is not a number", async () => {
  await expect(buildPage("bad-width-text", image('width="wide"'))).rejects.toThrow(
    '[resux] Image width "wide" is not a number.',
  );
});

it("fails the build on two different values for the same parameter", async () => {
  await expect(
    buildPage("conflict", image('format="webp" formats="png"')),
  ).rejects.toThrow(
    '[resux] Conflicting formats: format="webp" and formats="png". Put every format in one prop.',
  );
});

it("fails the build on a video format that can never work", async () => {
  await expect(
    buildPage("bad-video-format", '<main><ResuxVideo src="/media/clip.mp4" format="avi" /></main>'),
  ).rejects.toThrow('[resux] Unsupported video format "avi". Available formats: mp4, webm.');
});

it("warns but builds when a densities list carries an entry that is dropped", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("warn-densities", image('width="320" densities="1,0,2"'));
  expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
    "Image densities dropped 0; every entry must be a positive number.",
  );
});

it("warns but builds when a width is rounded", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("warn-round", image('width="320.5"'));
  expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).toContain(
    "Image width 320.5 is rounded to 321.",
  );
});

it("builds a page whose media props can all be honoured, without warnings", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("good", image('width="320" quality="80" fit="cover" format="webp" densities="1,2"'));
  expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain("[resux] Warning:");
});
