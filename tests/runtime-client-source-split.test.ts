import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { getClientRuntimeMediaSource, getClientRuntimeSource } from "../src/runtime/index.js";

const runtimeDir = new URL("../src/runtime/", import.meta.url);
const partsDir = new URL("client-source/", runtimeDir);

describe("client runtime source is split into parts", () => {
  it("keeps the runtime entry small and each part under 80 KB", async () => {
    const entry = await readFile(new URL("index.ts", runtimeDir), "utf8");
    expect(entry.split("\n").length).toBeLessThan(12000);
    const parts = (await readdir(partsDir)).filter((name) => /^part-\d+\.ts$/.test(name));
    expect(parts.length).toBeGreaterThanOrEqual(8);
    for (const name of parts) {
      const source = await readFile(new URL(name, partsDir), "utf8");
      expect(source.length, name).toBeLessThan(80_000);
    }
  });

  it("reports a failed delegated handler to the console as well as to the handler-error event", () => {
    const source = getClientRuntimeSource();
    expect(source).toContain('[resux] Handler');
    expect(source).toContain('"resux:handler-error"');
  });

  it("joins the parts into one script with the package registry and transition tags filled in", () => {
    const source = getClientRuntimeSource();
    expect(source.startsWith("\nconst scopeCache = new Map();")).toBe(true);
    expect(source).toContain("installResux();\n");
    // The eager runtime ends with the shared exports the lazy media chunk imports back.
    expect(source).toContain("export { dispatchManagedEvent, escapeHtml, escapeAttribute, isManagedMediaDebugEnabled, logManagedMediaDebug, managedPageLoadReady, RESUX_LAZY_PLACEHOLDER_SRC, RESUX_DEFAULT_PLACEHOLDER_SRC };");
    expect(source).toContain("const resuxPackageImporters = ");
    expect(source).toMatch(/const unsafeClientTransitionContainerTags = new Set\(\[.*\]\);/);
    expect(source).not.toContain("${");

    const media = getClientRuntimeMediaSource();
    expect(media).toContain('from "./runtime-client.mjs"');
    expect(media).toContain("function installManagedMedia(");
    expect(media).toContain("export {");
  });
});
