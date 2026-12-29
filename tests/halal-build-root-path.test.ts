import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";
import { withoutBuildRootPath } from "../src/halal-core/runtime/generatedShapes.js";
import { checkChildSafety } from "../src/halal-core/rules/childSafetyRules.js";

// A clean build failed on the name of its own temporary directory: the child-safety rule matched a substring, the
// fixture built in `/tmp/resux-browser-CsAmUf`, and the absolute path appears in every server chunk, so 20 files
// "matched" a name nobody wrote. The machine value is excluded here. The rule itself now stops at a longer run of
// letters and digits as well (see wordBounded), which is what keeps a name from being read as content anywhere.

const placeholder = (length: number) => "x".repeat(length);

describe("the build's own path is not content", () => {
  it("blanks a POSIX root, in place and at the same length", () => {
    const root = "/tmp/resux-browser-CsAmUf";
    const text = `const p = "${root}/browser-app/component.vue";`;
    const out = withoutBuildRootPath(text, root);
    expect(out).not.toContain(root);
    expect(out).toContain(placeholder(root.length));
    expect(out.length).toBe(text.length);
    expect(checkChildSafety(out)).toEqual([]);
  });

  it("blanks a Windows root and the escaped form a JavaScript string carries", () => {
    const root = "C:\\Users\\X\\csam-app";
    const plain = 'see C:\\Users\\X\\csam-app\\pages\\index.vue';
    const escaped = 'see "C:\\\\Users\\\\X\\\\csam-app\\\\pages\\\\index.vue"';
    expect(checkChildSafety(plain)).not.toEqual([]);
    expect(checkChildSafety(withoutBuildRootPath(plain, root))).toEqual([]);
    expect(checkChildSafety(withoutBuildRootPath(escaped, root))).toEqual([]);
  });

  it("does not eat a longer word that starts with the root", () => {
    // The boundary is what keeps a short root from blanking unrelated text: `/app` is a root in a container, and
    // `/application` is not that path.
    const out = withoutBuildRootPath("see /application and /app/pages", "/app");
    expect(out).toContain("/application");
    expect(out).not.toContain("/app/pages");
  });

  it("still matches the rule in real content", () => {
    // The other half: the exclusion is about the path, not about the word. Text the project wrote is read as before,
    // including a term glued to the word that names the material, which the rule carries as one of its own forms.
    expect(checkChildSafety("a page about csam")).toEqual(["csam"]);
    expect(checkChildSafety("csamporn.example")).toEqual(["csamporn"]);
  });

  it("leaves a scanned file clean when the only match is the project's own path", async () => {
    // End to end through the scanner: the file holds the absolute path and nothing else that the rule reads.
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-CsAm-"));
    try {
      await mkdir(path.join(root, "pages"), { recursive: true });
      await writeFile(
        path.join(root, "pages", "index.vue"),
        `<template><main>hello</main></template>\n<!-- built at ${root}/browser-app -->\n`,
        "utf8",
      );
      const scanned = scanContentFiles(root, root);
      expect(scanned.length).toBeGreaterThan(0);
      const joined = scanned.map((entry) => entry.text).join("\n");
      expect(joined).not.toContain(root);
      expect(scanned.flatMap((entry) => checkChildSafety(entry.text))).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
