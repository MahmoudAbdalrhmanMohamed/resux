import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { scanApiRoutes } from "../src/halal-core/scanner/scanApiRoutes.js";
import { scanRoutes } from "../src/halal-core/scanner/scanRoutes.js";

// The two route scanners used to carry a copy each of the same directory walk. They now share walkFiles, and this
// pins what each one does with the paths it gets back, so a change to the walk or to a mapping shows up here rather
// than in a rule that quietly judges nothing.
function project(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "resux-route-walk-"));
  const write = (relative: string) => {
    const full = path.join(root, relative);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, "export default {};\n");
  };
  write("pages/index.vue");
  write("pages/about.vue");
  write("pages/blog/index.vue");
  write("pages/blog/[slug].vue");
  write("pages/deep/nested/leaf.tsx");
  write("server/api/hello.ts");
  write("server/api/nested/deep.ts");
  write("server/routes/health.ts");
  write("server/utils/helper.ts");
  write("server/readme.md");
  return root;
}

describe("route scanners share one walk", () => {
  it("turns page files into route names", () => {
    expect(scanRoutes(project()).sort()).toEqual([
      "/",
      "about",
      "blog",
      "blog/[slug]",
      "deep/nested/leaf",
    ].sort());
  });

  it("keeps only api and routes entries under server", () => {
    expect(scanApiRoutes(project()).sort()).toEqual([
      "api/hello",
      "api/nested/deep",
      "routes/health",
    ].sort());
  });

  it("returns nothing when the folder is not there", () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), "resux-route-walk-empty-"));
    expect(scanRoutes(empty)).toEqual([]);
    expect(scanApiRoutes(empty)).toEqual([]);
  });
});
