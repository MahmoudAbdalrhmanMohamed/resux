import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normalizeIconSize } from "../src/icons/constants.js";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

// docs/components/icon.md: "size | string | number | '1.25rem' | Applied to font-size; numeric values become pixels."
// A template's `size="24"` reaches the renderer as the string "24", so the server used to emit
// style="font-size: 24; width: 24; height: 24" - which a browser ignores, because a CSS length needs a unit. The icon
// silently rendered at its inherited size while the docs promised pixels.

let fixture: MediaEndpointFixture;
let html = "";

beforeAll(async () => {
  fixture = await startMediaEndpointFixture(
    "icon-size-units",
    {},
    {
      page: `<template><main>
        <ResuxIcon name="unitless" size="24" />
        <ResuxIcon name="rem" size="2rem" />
        <ResuxIcon name="pixel" size="24px" />
      </main></template>`,
    },
  );
  html = await (await fetch(`${fixture.base}/`)).text();
});

afterAll(async () => {
  await fixture.close();
});

function styleOf(caseName: string): string {
  const match = html.match(new RegExp(`<span[^>]*data-icon-name="${caseName}"[^>]*>`));
  expect(match, caseName).not.toBeNull();
  return (match![0].match(/style="([^"]*)"/) ?? ["", ""])[1]!;
}

describe("a numeric icon size", () => {
  it("becomes pixels in the rendered style", () => {
    const style = styleOf("unitless");
    expect(style).toContain("font-size: 24px;");
    expect(style).toContain("width: 24px;");
    expect(style).toContain("height: 24px;");
    expect(style).not.toContain("font-size: 24;");
  });

  it("keeps a unit-bearing string as the author wrote it", () => {
    expect(styleOf("rem")).toContain("font-size: 2rem;");
    expect(styleOf("pixel")).toContain("font-size: 24px;");
  });
});

describe("normalizeIconSize", () => {
  it("turns a number and a unitless numeric string into pixels", () => {
    expect(normalizeIconSize(24)).toBe("24px");
    expect(normalizeIconSize("24")).toBe("24px");
    expect(normalizeIconSize(" 24 ")).toBe("24px");
    expect(normalizeIconSize("1.5")).toBe("1.5px");
    expect(normalizeIconSize(0)).toBe("0px");
  });

  it("leaves a value that already carries a unit alone", () => {
    for (const value of ["2rem", "1.25rem", "24px", "1.5em", "50%", "var(--icon-size)", "calc(1rem + 2px)"]) {
      expect(normalizeIconSize(value)).toBe(value);
    }
  });

  it("falls back to the default for an empty or unusable value", () => {
    expect(normalizeIconSize(undefined)).toBe("1.25rem");
    expect(normalizeIconSize("")).toBe("1.25rem");
    expect(normalizeIconSize("   ")).toBe("1.25rem");
    expect(normalizeIconSize(Number.NaN)).toBe("1.25rem");
    expect(normalizeIconSize(Number.POSITIVE_INFINITY)).toBe("1.25rem");
  });
});
