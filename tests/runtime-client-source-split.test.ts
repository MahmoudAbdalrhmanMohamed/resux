import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { getClientRuntimeMediaSource, getClientRuntimeSource } from "../src/runtime/index.js";

const runtimeDir = new URL("../src/runtime/", import.meta.url);
const partsDir = new URL("client-source/", runtimeDir);

// The cap exists to stop one part becoming monolithic, not to freeze a size: the runtime is joined from these files,
// so a part that grows past it is a part that has taken on a second job. 82,000 since 2026-12-30, set for part-07 - the
// mount and render half - which reached the point where any change to it needed room. That split landed on 2026-12-31:
// the client renderer - patches, nodes, blocks and the client children a block holds - is part-render.ts now, joined in
// part-07's old position, and part-07 is 37,053 characters against this cap instead of 81,557. Every .ts file in
// client-source is capped, whatever it is called: the directory is the unit, not a naming convention, because a pattern
// is a hole one shape over - part-[a-z0-9-]+ misses the next helpers.ts or partMedia.ts the same way part-\d+ missed
// part-media.ts. A file added to that folder is a part the moment it exists, without anyone remembering to widen a
// pattern.
const PART_LIMIT = 82_000;

describe("client runtime source is split into parts", () => {
  it("keeps the runtime entry small and each part under the cap", async () => {
    const entry = await readFile(new URL("index.ts", runtimeDir), "utf8");
    expect(entry.split("\n").length).toBeLessThan(12000);
    const parts = (await readdir(partsDir)).filter((name) => name.endsWith(".ts"));
    expect(parts.length).toBeGreaterThanOrEqual(8);
    for (const name of parts) {
      const source = await readFile(new URL(name, partsDir), "utf8");
      expect(source.length, name).toBeLessThan(PART_LIMIT);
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
