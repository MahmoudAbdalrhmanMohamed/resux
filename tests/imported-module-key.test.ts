import { describe, expect, it } from "vitest";
import { importedServerModuleKey } from "../src/compiler/importedModuleKey.js";

// The bundled server build looks a compiled copy up by the path the compiler recorded for it, relative to the build
// output. That lookup ran on Linux and did nothing on a Windows runner, where the same directory arrives with a drive
// letter in another case; these cases pin the logic itself so the platform is a confirmation rather than the lesson.

describe("the key a bundled server build looks a compiled copy up by", () => {
  it("matches a posix path under the output directory", () => {
    expect(importedServerModuleKey("/work/app/.resux/server/imported/shared/counter.mjs", "/work/app/.resux"))
      .toBe("server/imported/shared/counter.mjs");
  });

  it("matches a backslash path", () => {
    expect(importedServerModuleKey("C:\\work\\app\\.resux\\server\\imported\\shared\\counter.mjs", "C:\\work\\app\\.resux"))
      .toBe("server/imported/shared/counter.mjs");
  });

  it("matches when the drive letter's case differs between the output directory and the id", () => {
    expect(importedServerModuleKey("c:/work/app/.resux/server/imported/shared/counter.mjs", "C:\\work\\app\\.resux"))
      .toBe("server/imported/shared/counter.mjs");
    expect(importedServerModuleKey("C:/work/app/.resux/server/imported/shared/counter.mjs", "c:/work/app/.resux"))
      .toBe("server/imported/shared/counter.mjs");
  });

  it("matches a UNC path", () => {
    expect(importedServerModuleKey(
      "\\\\buildhost\\share\\app\\.resux\\server\\imported\\shared\\counter.mjs",
      "\\\\buildhost\\share\\app\\.resux",
    )).toBe("server/imported/shared/counter.mjs");
  });

  it("takes the copy that sits under the output directory when the marker appears twice", () => {
    // The copied path itself contains the marker, so the first one after the output directory is the right one and the
    // later one would key a file the compiler never wrote.
    expect(importedServerModuleKey(
      "/work/app/.resux/server/imported/server/imported/counter.mjs",
      "/work/app/.resux",
    )).toBe("server/imported/server/imported/counter.mjs");
  });

  it("falls back to the marker when the id is not spelled from the output directory", () => {
    // The Windows shape the fallback exists for: the same output directory, spelled from a root the compiler and the
    // bundler do not agree on. Its own name in front of the marker is what makes it a copy.
    expect(importedServerModuleKey("/mnt/other/.resux/server/imported/shared/counter.mjs", "/work/app/.resux"))
      .toBe("server/imported/shared/counter.mjs");
  });

  it("refuses a lookalike directory that is not the output directory", () => {
    // An app may hold a directory literally named server/imported. Mapping it would hand the bundle a source the id
    // never named - a wrong module rather than a missing one.
    expect(importedServerModuleKey("/etc/server/imported/shared/counter.mjs", "/work/app/.resux")).toBeNull();
    expect(importedServerModuleKey("C:\\etc\\server\\imported\\shared\\counter.mjs", "C:\\work\\app\\.resux")).toBeNull();
  });

  it("refuses a marker that appears only in a query", () => {
    expect(importedServerModuleKey("/work/app/pages/index.mjs?v=/server/imported/shared/counter.mjs", "/work/app/.resux"))
      .toBeNull();
    expect(importedServerModuleKey("/tmp/x?v=/.resux/server/imported/shared/counter.mjs", "/work/app/.resux")).toBeNull();
  });

  it("still keys a copy that carries a query", () => {
    expect(importedServerModuleKey("/work/app/.resux/server/imported/shared/counter.mjs?t=1798587909623", "/work/app/.resux"))
      .toBe("server/imported/shared/counter.mjs");
  });

  it("refuses a key that climbs out of the copies", () => {
    expect(importedServerModuleKey("/work/app/.resux/server/imported/../../secrets.mjs", "/work/app/.resux")).toBeNull();
    expect(importedServerModuleKey("/work/app/.resux/server/imported/../m0.mjs", "/work/app/.resux")).toBeNull();
  });

  it("refuses an id that is not a copy at all", () => {
    expect(importedServerModuleKey("/work/app/pages/index.vue", "/work/app/.resux")).toBeNull();
    expect(importedServerModuleKey("resuxjs/vue-runtime", "/work/app/.resux")).toBeNull();
    expect(importedServerModuleKey("/work/app/.resux/server/imported", "/work/app/.resux")).toBeNull();
  });
});
