// The theme check loads committed Tailwind CSS instead of compiling it, because the compile step ran
// `npm install tailwindcss` inside the browser job - Browser resumability, one of the four required checks - and a
// package publishing mid-run was enough to redden a required check on 2026-12-17. These tests hold that: the fixtures
// exist, each says which Tailwind built it, and the script installs nothing.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  TAILWIND_VERSIONS,
  THEME_TAILWIND_FIXTURES,
  themeTailwindFixturePath,
} from "../scripts/lib/theme-tailwind-fixtures.mjs";

const root = process.cwd();
const script = readFileSync(path.join(root, "scripts", "test-theme-tailwind.mjs"), "utf8");

describe("the theme tailwind fixtures", () => {
  it("covers both Tailwind families the check asserts on", () => {
    expect(THEME_TAILWIND_FIXTURES.map((fixture) => fixture.variant.family)).toEqual(["v3", "v4", "v4"]);
  });

  it("names the Tailwind version each fixture was built with, and matches the pinned version", () => {
    for (const fixture of THEME_TAILWIND_FIXTURES) {
      const text = readFileSync(themeTailwindFixturePath(root, fixture), "utf8");
      const header = text.split("\n", 1)[0];
      expect(header, `${fixture.file} header`).toContain(`tailwindcss ${fixture.tailwind}`);
      expect(fixture.tailwind, `${fixture.file} version`).toBe(TAILWIND_VERSIONS[fixture.variant.family]);
      expect(text, `${fixture.file} compiled output`).toMatch(/dark\\:bg-black/);
    }
  });

  it("does not install anything at run time", () => {
    // The whole point of the fixtures is that the browser job never reaches the registry for Tailwind. A future edit
    // that puts an install back has to fail here rather than show up as an unexplained red on a required check.
    expect(script).not.toContain("spawnSync");
    expect(script).not.toMatch(/["']install["']/);
    expect(script).toContain("readThemeTailwindFixture");
  });
});
