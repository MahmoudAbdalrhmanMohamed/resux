import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";
import { createHalalRuntimeGuard } from "../src/halal-core/runtime/guard.js";
import { checkChildSafety } from "../src/halal-core/rules/childSafetyRules.js";

// A build root reached through a link is one directory and two strings. macOS runs its temporary directories that way -
// `os.tmpdir()` answers `/var/folders/...`, whose realpath is `/private/var/folders/...`, because `/var` is a link into
// `/private` - so a build there is handed one spelling and writes the other, and a pass that blanks only one of them
// leaves the other in the text. That is what a red macOS nightly found and a green Linux run could not: both failures
// were on the machine's own temp path, not on the code path the tests named.
//
// The fixture builds the condition rather than borrowing it from the platform, so the case is the same on every OS: a
// real directory, a link to it, and a build handed the link while the text carries either spelling. The directory is
// named after the term the child-safety rule reads, so an unblanked spelling is not only present in the text, it is a
// match - which is the failure the blanking exists to prevent.

// Both directories are canonicalised before they are used, so the fixture holds exactly the two spellings it is about.
// Left as `mkdtemp` returned them, the fixture would have a third - on a machine whose own temp directory is a link, the
// one it created is a link spelling too - and a case about two spellings would be asserting against three.
async function symlinkedRoot(prefix: string): Promise<{ real: string; link: string }> {
  const real = await realpath(await mkdtemp(path.join(os.tmpdir(), `${prefix}-real-`)));
  const linkParent = await realpath(await mkdtemp(path.join(os.tmpdir(), `${prefix}-link-`)));
  const link = path.join(linkParent, "app");
  await symlink(real, link, "dir");
  return { real, link };
}

describe("the build root is blanked in every spelling it can be written in", () => {
  it("blanks the spelling the build was handed, when that spelling is a link", async () => {
    // The scanner realpaths the root it walks, so before this case existed the text kept the link spelling and the
    // rule read the directory's own name as content.
    const { real, link } = await symlinkedRoot("resux-build-root-CsAm");
    try {
      await mkdir(path.join(real, "pages"), { recursive: true });
      await writeFile(
        path.join(real, "pages", "index.vue"),
        `<template><main>hello</main></template>\n<!-- built at ${link}/browser-app -->\n`,
        "utf8",
      );

      const scanned = scanContentFiles(link, link);

      expect(scanned.length).toBeGreaterThan(0);
      const joined = scanned.map((entry) => entry.text).join("\n");
      expect(joined, "the build root survives in the spelling the build was handed").not.toContain(link);
      expect(scanned.flatMap((entry) => checkChildSafety(entry.text))).toEqual([]);
    } finally {
      await rm(real, { recursive: true, force: true });
    }
  });

  it("blanks the real spelling too, so the fix is not the other half of the same bug", async () => {
    // The direction that already worked: a build handed the link writes the real path. Blanking only the spelling the
    // caller passed would leave this one, which is the same defect facing the other way.
    const { real, link } = await symlinkedRoot("resux-build-root-CsAm");
    try {
      await mkdir(path.join(real, "pages"), { recursive: true });
      await writeFile(
        path.join(real, "pages", "index.vue"),
        `<template><main>hello</main></template>\n<!-- built at ${real}/browser-app -->\n`,
        "utf8",
      );

      const scanned = scanContentFiles(link, link);

      const joined = scanned.map((entry) => entry.text).join("\n");
      expect(joined, "the build root survives in its real spelling").not.toContain(real);
      expect(scanned.flatMap((entry) => checkChildSafety(entry.text))).toEqual([]);
    } finally {
      await rm(real, { recursive: true, force: true });
    }
  });

  it("blanks both spellings at request time as well, which is the pass a rendered page goes through", async () => {
    const { real, link } = await symlinkedRoot("resux-build-root-CsAm");
    try {
      // The server is given the link, the way a deployment directory is given as it was written in a script. A body
      // that carries either spelling of it is the same machine value and must be read the same way.
      const guard = createHalalRuntimeGuard({ appRoot: link });
      for (const [label, spelling] of [["the spelling it was given", link], ["the real spelling", real]] as const) {
        const decision = await guard.check({
          kind: "dynamic_page",
          route: "/",
          text: `built at ${spelling}/browser-app`,
        });
        expect(decision.allowed, `a body carrying ${label} of the app root was refused: ${decision.reasons.join("; ")}`)
          .toBe(true);
      }
    } finally {
      await rm(real, { recursive: true, force: true });
    }
  });

  it("still refuses the term written as content, so the blanking is about the path and not the word", async () => {
    const { real, link } = await symlinkedRoot("resux-build-root-CsAm");
    try {
      const guard = createHalalRuntimeGuard({ appRoot: link });
      const decision = await guard.check({ kind: "dynamic_page", route: "/", text: "a page about csamporn.example" });
      expect(decision.allowed).toBe(false);
    } finally {
      await rm(real, { recursive: true, force: true });
    }
  });
});
