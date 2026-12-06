import { afterAll, beforeAll, expect, it } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

let fixture: MediaEndpointFixture;
let html = "";

beforeAll(async () => {
  fixture = await startMediaEndpointFixture(
    "icon-props",
    { "public/img/source.png": Buffer.from("x") },
    {
      page: `<template><main>
        <ResuxIcon name="plain" />
        <ResuxIcon name="colored" color="rebeccapurple" />
        <ResuxIcon name="unstyled" unstyled />
        <ResuxIcon name="full" unstyled class="mine" color="rebeccapurple" size="2rem" title="Done" />
      </main></template>`,
    },
  );
  html = await (await fetch(`${fixture.base}/`)).text();
});

afterAll(async () => {
  await fixture.close();
});

function icon(caseName: string): { tag: string; svg: string } {
  const pattern = new RegExp(`<span[^>]*data-icon-name="${caseName}"[^>]*>.*?</span>`);
  const match = html.match(pattern);
  expect(match, caseName).not.toBeNull();
  const tag = (match![0].match(/^<span[^>]*>/) ?? [""])[0];
  const svg = (match![0].match(/<svg[^>]*>/) ?? [""])[0];
  return { tag, svg };
}

it("carries the framework class when it is styled", async () => {
  expect(icon("plain").tag).toContain('class="resux-icon"');
});

it("does not paint a colour the caller did not ask for", async () => {
  expect(icon("plain").tag).not.toContain("color:");
});

it("applies the colour the caller asked for", async () => {
  expect(icon("colored").tag).toContain("color: rebeccapurple;");
});

it("paints the glyph with currentColor so the colour reaches it", async () => {
  expect(icon("plain").svg).toContain('fill="currentColor"');
  expect(icon("colored").svg).toContain('fill="currentColor"');
  expect(icon("colored").svg).not.toMatch(/fill="#/);
});

it("omits the framework class when unstyled", async () => {
  expect(icon("unstyled").tag).not.toContain("resux-icon");
});

it("removes only the class when unstyled", async () => {
  const full = icon("full").tag;
  expect(full).not.toContain("resux-icon");
  expect(full).toContain('class="mine"');
  expect(full).toContain("color: rebeccapurple;");
  expect(full).toContain("font-size: 2rem;");
  expect(full).toContain('title="Done"');
  expect(full).toContain('data-icon-name="full"');
});
