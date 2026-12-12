import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createNitroConfig } from "../src/cli.js";

// The scaffolder shipped a hand-written nitro.config.ts that its own prepare step then rewrote: the generated plugins
// list, the .resux/public asset entry, the immutable asset rules and the no-store module rules were inserted by string
// edits, and the result had broken indentation. A fresh scaffold now ships exactly the file prepare would write, so
// prepare has nothing to change.

const templatePath = path.resolve(import.meta.dirname, "../templates/default/nitro.config.ts");

describe("the scaffold's nitro.config.ts", () => {
  it("is exactly what the framework generates for a new project", async () => {
    const template = await readFile(templatePath, "utf8");
    expect(template).toBe(createNitroConfig());
  });

  it("already carries the entries prepare used to insert", async () => {
    const template = await readFile(templatePath, "utf8");
    expect(template).toContain("getResuxGeneratedPlugins");
    expect(template).toContain('dir: ".resux/public"');
    expect(template).toContain('"cache-control": "no-store"');
    expect(template).toContain("immutable");
    expect(template).toContain("cloudflare");
  });
});
