import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractSourceBlock } from "./helpers/source-block.js";
import { compileVueSource, I18N_REF_PROPERTIES } from "resuxjs/compiler";

// useI18n() returns UseI18nResult (src/i18n/index.ts), a plain object, and `locale` and `dir` are computed refs
// inside it. The object itself is not a ref, so the transform must not unwrap the local, and it must unwrap the
// property: `{{ i18n.locale }}` means `i18n.locale.value`. Before this rule it rendered `[object Object]` with a
// 200 and no error.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "I18nProbe.vue", id: "i0", name: "I18nProbe" }).serverSource;
}

const i18nSetup = "const i18n = useI18n()";

describe("a template expression reading a UseI18nResult ref property unwraps that property", () => {
  it("reads i18n.locale through .value", () => {
    expect(compile("{{ i18n.locale }}", i18nSetup)).toContain("i18n.locale.value");
  });

  it("reads i18n.dir through .value", () => {
    expect(compile("{{ i18n.dir }}", i18nSetup)).toContain("i18n.dir.value");
  });

  it("reads the property inside a condition", () => {
    expect(compile('<h1 v-if="i18n.locale">x</h1>', i18nSetup)).toContain("i18n.locale.value");
  });

  it("does not unwrap the i18n object itself", () => {
    expect(compile("{{ i18n }}", i18nSetup)).not.toContain("i18n.value");
  });

  it("leaves the plain members alone", () => {
    expect(compile("{{ i18n.t('x') }}", i18nSetup)).not.toContain("i18n.t.value");
    expect(compile("{{ i18n.locales }}", i18nSetup)).not.toContain("i18n.locales.value");
  });

  it("keeps the destructured form byte for byte", () => {
    const setup = "const { locale, dir, t } = useI18n()";
    expect(compile("{{ locale }}", setup)).toContain("locale.value");
    expect(compile("{{ dir }}", setup)).toContain("dir.value");
    expect(compile("{{ t('x') }}", setup)).not.toContain("t.value");
  });

  it("never unwraps the same property twice", () => {
    expect(compile('<h1 v-if="i18n.locale">x</h1>', i18nSetup)).not.toContain(".value.value");
  });

  it("keeps an explicit .value read of the property exactly as written", () => {
    // tests/apps/site-types/pages/i18n.vue renders i18n.locale.value. Appending a second .value turns the
    // expression into i18n.locale.value.value, which reads .value off a string and renders nothing.
    const html = compile("{{ i18n.locale.value }}", i18nSetup);
    expect(html).toContain("i18n.locale.value");
    expect(html).not.toContain(".value.value");
    expect(compile("{{ i18n.dir.value }}", i18nSetup)).not.toContain(".value.value");
  });
});

describe("the enumerated i18n property set matches the UseI18nResult type", () => {
  it("every computed property of UseI18nResult is in I18N_REF_PROPERTIES", async () => {
    const source = await readFile(path.join(process.cwd(), "src", "i18n", "index.ts"), "utf8");
    const block = extractSourceBlock(source, "export interface UseI18nResult {");
    // This block's property list is the same whether the slice is right or runs to the end of the file - no other
    // declaration in that file starts a line with two spaces and a computed property - so the list alone proves
    // nothing about where the slice stopped. The export count does not prove it either: the declaration after this one
    // is `function isRecord`, which is not exported, so a slice one brace too wide still carries a single `export `
    // line. Two lines start at column 0 in a correct block, the declaration and its closing brace, and four do when the
    // slice runs one brace past it. `endsWith` guards a caller that passes a different end marker, nothing else.
    expect(block.endsWith("\n}")).toBe(true);
    expect(block.match(/^export /gm) ?? []).toHaveLength(1);
    expect(block.match(/^\S/gm) ?? []).toHaveLength(2);
    const refProperties = [...block.matchAll(/^ {2}(\w+): ReturnType<typeof computed</gm)].map((match) => match[1]).sort();
    expect(refProperties.length).toBeGreaterThan(0);
    expect(refProperties).toEqual([...I18N_REF_PROPERTIES].sort());
  });
});
