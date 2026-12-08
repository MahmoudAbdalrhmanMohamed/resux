import { describe, expect, it } from "vitest";
import { sanitizeSvgBody } from "../src/icons/parser.ts";

describe("sanitizeSvgBody allowlist", () => {
  it("removes a script element and its content", () => {
    const out = sanitizeSvgBody(`<script>alert(1)</script><path d="M0 0h24v24H0z" fill="currentColor"/>`);
    expect(out).not.toContain("script");
    expect(out).not.toContain("alert");
    expect(out).toContain(`<path d="M0 0h24v24H0z" fill="currentColor"/>`);
  });

  it("removes a foreignObject element and its content", () => {
    const out = sanitizeSvgBody(
      `<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject><circle cx="4" cy="4" r="2"/>`
    );
    expect(out).not.toContain("foreignObject");
    expect(out).not.toContain("hi");
    expect(out).toContain(`<circle cx="4" cy="4" r="2"/>`);
  });

  it("removes on* event handler attributes", () => {
    const out = sanitizeSvgBody(`<path d="M0 0h24v24H0z" onload="alert(1)" onclick='alert(2)' fill="currentColor"/>`);
    expect(out).not.toContain("onload");
    expect(out).not.toContain("onclick");
    expect(out).not.toContain("alert");
    expect(out).toContain(`<path d="M0 0h24v24H0z" fill="currentColor"/>`);
  });

  it("removes a javascript: href", () => {
    const out = sanitizeSvgBody(`<use href="javascript:alert(1)"/>`);
    expect(out).not.toContain("javascript");
    expect(out).not.toContain("alert");
  });

  it("removes a use pointing off-document", () => {
    const out = sanitizeSvgBody(`<use xlink:href="https://evil.example/sprite.svg#icon" x="0" y="0"/>`);
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("href");
    expect(out).toContain(`<use x="0" y="0"/>`);
  });

  it("keeps a sprite glyph that defines a symbol and references it locally", () => {
    const sprite = `<symbol id="dot" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="currentColor"/></symbol><use href="#dot" x="0" y="0"/>`;
    expect(sanitizeSvgBody(sprite)).toBe(sprite);
  });

  it("keeps a text glyph with its presentation attributes", () => {
    const text = `<text x="4" y="18" font-family="sans-serif" font-size="16" font-weight="700" text-anchor="middle" fill="currentColor">Aa</text>`;
    const out = sanitizeSvgBody(text);
    expect(out).toBe(text);
    expect(out).toContain(">Aa</text>");
  });

  it("still drops a symbol that carries script", () => {
    const out = sanitizeSvgBody(`<symbol id="s"><script>alert(1)</script><circle cx="1" cy="1" r="1"/></symbol>`);
    expect(out).not.toContain("script");
    expect(out).not.toContain("alert");
    expect(out).toBe(`<symbol id="s"><circle cx="1" cy="1" r="1"/></symbol>`);
  });

  it("keeps a real glyph drawn with path, circle, rect, defs, clipPath and a local use intact", () => {
    const glyph = [
      `<defs><clipPath id="clip"><rect x="0" y="0" width="24" height="24"/></clipPath></defs>`,
      `<g clip-path="url(#clip)">`,
      `<path d="M12 2a10 10 0 100 20 10 10 0 000-20z" fill="currentColor" fill-rule="evenodd"/>`,
      `<circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="2"/>`,
      `<rect x="1" y="1" width="22" height="22" rx="3" fill="none" stroke="currentColor"/>`,
      `<use href="#clip" x="0" y="0"/>`,
      `</g>`,
    ].join("");
    const out = sanitizeSvgBody(glyph);
    expect(out).toContain(`<defs><clipPath id="clip"><rect x="0" y="0" width="24" height="24"/></clipPath></defs>`);
    expect(out).toContain(`<g clip-path="url(#clip)">`);
    expect(out).toContain(`<path d="M12 2a10 10 0 100 20 10 10 0 000-20z" fill="currentColor" fill-rule="evenodd"/>`);
    expect(out).toContain(`<circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="2"/>`);
    expect(out).toContain(`<rect x="1" y="1" width="22" height="22" rx="3" fill="none" stroke="currentColor"/>`);
    expect(out).toContain(`<use href="#clip" x="0" y="0"/>`);
    expect(out).toBe(glyph);
  });
});
