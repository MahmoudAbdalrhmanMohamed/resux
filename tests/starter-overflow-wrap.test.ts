import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The starter stylesheet had no overflow-wrap, so an unbroken word or URL in a heading scrolled the page sideways at
// 375px. Both stylesheets the template ships set it, so a fresh scaffold wraps long words instead of widening the page.

const root = path.resolve(import.meta.dirname, "../templates/default");

describe("the starter stylesheets", () => {
  it("wrap an unbroken word instead of scrolling the page sideways", async () => {
    for (const file of ["public/styles.css", "assets/css/main.css"]) {
      const css = await readFile(path.join(root, file), "utf8");
      expect(css, file).toMatch(/overflow-wrap:\s*(anywhere|break-word)/);
    }
  });

  it("applies the rule to the document body, which every page inherits", async () => {
    const css = await readFile(path.join(root, "public/styles.css"), "utf8");
    const body = /body\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(body).toMatch(/overflow-wrap:\s*(anywhere|break-word)/);
  });
});
