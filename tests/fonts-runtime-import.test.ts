import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// Vercel ships the published package as-is instead of bundling it, so the
// imports at the top of a runtime entry are resolved from the function's own
// node_modules. Build-time libraries such as fontaine and fontless are not
// packaged there, so a page that imports `googleFont` from "resuxjs/fonts" used
// to crash the function with ERR_MODULE_NOT_FOUND before rendering anything.
describe("resuxjs/fonts runtime import", () => {
  it("has no static imports of the build-time font libraries", () => {
    const source = readFileSync(new URL("../dist/fonts/index.js", import.meta.url), "utf8");

    expect(source).not.toMatch(/from\s*["']fontaine["']/);
    expect(source).not.toMatch(/from\s*["']fontless["']/);
    expect(source).toMatch(/import\(\s*["']fontaine["']\s*\)/);
    expect(source).toMatch(/import\(\s*["']fontless["']\s*\)/);
  });

  it("loads and exposes googleFont without the build-time font libraries installed", async () => {
    const isolatedRoot = mkdtempSync(path.join(tmpdir(), "resux-fonts-runtime-"));
    cpSync(new URL("../dist", import.meta.url), path.join(isolatedRoot, "dist"), {
      recursive: true,
    });

    const fontsEntry = pathToFileURL(path.join(isolatedRoot, "dist/fonts/index.js")).href;
    const fontsModule = await import(fontsEntry);

    expect(fontsModule.googleFont({ name: "Inter", weights: [400, 700] })).toEqual({
      name: "Inter",
      weights: [400, 700],
      provider: "google",
    });
    expect(fontsModule.localFont({ name: "Brand", src: "/fonts/brand.woff2" })).toEqual({
      name: "Brand",
      src: "/fonts/brand.woff2",
      provider: "local",
    });
  });
});
