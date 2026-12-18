import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";
import { registerOfflineCollection } from "../src/icons/offline-loader.ts";

let fixture: MediaEndpointFixture;
let html = "";
let warnings: string[] = [];

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" fill="currentColor"/></svg>`;
const SPRITE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><symbol id="dot" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="currentColor"/></symbol><use href="#dot" x="0" y="0"/></svg>`;
const LETTERS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text x="12" y="18" font-family="sans-serif" font-size="16" font-weight="700" text-anchor="middle" fill="currentColor">Aa</text></svg>`;
const HOSTILE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>alert(1)</script><foreignObject><div>hi</div></foreignObject><rect x="1" y="1" width="22" height="22" onload="alert(2)" fill="currentColor"/><use href="https://evil.example/sprite.svg#i"/></svg>`;

// An offline collection installed for the build, the way a real "@iconify-json/lucide" install resolves.
registerOfflineCollection("lucide", {
  prefix: "lucide",
  width: 24,
  height: 24,
  icons: {
    check: { body: '<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2"/>' },
  },
});

beforeAll(async () => {
  const warn = vi.spyOn(console, "warn");
  fixture = await startMediaEndpointFixture(
    "icons-static",
    {
      "assets/icons/logo.svg": LOGO,
      "assets/icons/hostile.svg": HOSTILE,
      "assets/icons/sprite.svg": SPRITE,
      "assets/icons/letters.svg": LETTERS,
      "resux.config.ts": `export default { modules: [["resuxjs/icons", { aliases: { tick: "custom:logo" } }]] };`,
    },
    {
      page: `<template><main>
        <Icon name="custom:logo" />
        <Icon name="tick" />
        <Icon name="lucide:check" />
        <Icon name="custom:logo" mode="css" />
        <Icon name="custom:sprite" />
        <Icon name="custom:letters" />
        <Icon name="custom:hostile" />
        <Icon name="nope:missing" />
      </main></template>`,
    },
  );
  warnings = warn.mock.calls.map((call) => call.map((part) => String(part)).join(" "));
  warn.mockRestore();
  html = await (await fetch(`${fixture.base}/`)).text();
});

afterAll(async () => {
  await fixture.close();
});

function icon(name: string, index = 0): string {
  const pattern = new RegExp(`<span[^>]*data-icon-name="${name}"[^>]*>`, "g");
  const tags = [...html.matchAll(pattern)].map((match) => match[0]);
  expect(tags[index], `${name} #${index}`).toBeDefined();
  return tags[index];
}

it("inlines a custom svg named statically instead of rendering the placeholder", () => {
  expect(icon("custom:logo")).not.toContain("data-icon-fallback");
  expect(html).toContain("<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\"");
});

it("resolves an alias from the icons module at build time", () => {
  expect(icon("tick")).not.toContain("data-icon-fallback");
  expect(html).toContain("<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\"");
});

it("inlines an icon from an installed offline collection", () => {
  expect(icon("lucide:check")).not.toContain("data-icon-fallback");
  expect(html).toContain('<path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2"/>');
});

it("renders the css mask span when mode is css", () => {
  expect(icon("custom:logo", 1)).toContain("resux-icon--css");
  expect(icon("custom:logo", 1)).not.toContain("<svg");
  // Double quotes around the url, escaped in the attribute because the attribute is double-quoted. The encoded svg's
  // own attributes are single quotes, so a single-quoted url ended at the first of them, the declaration was dropped and
  // the span painted as a solid square of background-color: this assertion used to require exactly that, and 1.14.0
  // shipped it for every icon in css mode.
  expect(html).toContain("mask: url(&quot;data:image/svg+xml");
});

it("inlines a sprite glyph so its symbol and local use both survive", () => {
  expect(icon("custom:sprite")).not.toContain("data-icon-fallback");
  expect(html).toContain('<symbol id="dot" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="currentColor"/></symbol>');
  expect(html).toContain('<use href="#dot" x="0" y="0"/>');
});

it("inlines a text glyph so its letters render", () => {
  expect(icon("custom:letters")).not.toContain("data-icon-fallback");
  expect(html).toContain('<text x="12" y="18" font-family="sans-serif" font-size="16" font-weight="700" text-anchor="middle" fill="currentColor">Aa</text>');
});

it("inlines a glyph with its unsafe parts dropped rather than the raw markup", () => {
  expect(icon("custom:hostile")).not.toContain("data-icon-fallback");
  expect(html).not.toContain("<script");
  expect(html).not.toContain("alert(");
  expect(html).not.toContain("foreignObject");
  expect(html).not.toContain("evil.example");
  expect(html).toContain('<rect x="1" y="1" width="22" height="22" fill="currentColor"/>');
});

it("keeps the placeholder and warns for a name that cannot be resolved", () => {
  expect(icon("nope:missing")).toContain("data-icon-fallback=\"true\"");
  expect(warnings.some((line) => line.includes("nope:missing") && line.includes("could not be resolved"))).toBe(true);
});

it("ships no client script for a page made only of icons", () => {
  expect(html).not.toContain("<script");
});
