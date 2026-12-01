import { afterEach, describe, expect, it, vi } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

function compile(template: string): string[] {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  compileVueSource(
    `<script setup lang="ts">\nconst target = "body"\n</script>\n\n<template>\n${template}\n</template>`,
    { file: "Modal.vue", id: "m0", name: "Modal" },
  );
  const messages = warn.mock.calls.map((call) => String(call[0]));
  warn.mockRestore();
  return messages;
}

describe("compiler warning for teleport targets that are placed by the browser", () => {
  afterEach(() => vi.restoreAllMocks());

  it("warns for a literal target other than #teleports", () => {
    const warnings = compile(`<main><Teleport to="body"><p>x</p></Teleport></main>`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Modal.vue");
    expect(warnings[0]).toContain('<Teleport to="body">');
    expect(warnings[0]).toContain("not in the server HTML");
  });

  it("warns once per target and file, and again for a different target", () => {
    const twice = compile(`<main><Teleport to="body"><p>a</p></Teleport><Teleport to="body"><p>b</p></Teleport></main>`);
    expect(twice).toHaveLength(1);
    const two = compile(`<main><Teleport to="body"><p>a</p></Teleport><Teleport to="#modal-root"><p>b</p></Teleport></main>`);
    expect(two).toHaveLength(2);
  });

  it("warns for a teleport nested inside a component's slot content", () => {
    const warnings = compile(`<main><Card><Teleport to="body"><p>x</p></Teleport></Card></main>`);
    expect(warnings.some((w) => w.includes('<Teleport to="body">'))).toBe(true);
  });

  it("stays quiet for #teleports, a bound target, no target, and a disabled teleport", () => {
    expect(compile(`<main><Teleport to="#teleports"><p>x</p></Teleport></main>`)).toEqual([]);
    expect(compile(`<main><Teleport :to="target"><p>x</p></Teleport></main>`)).toEqual([]);
    expect(compile(`<main><Teleport><p>x</p></Teleport></main>`)).toEqual([]);
    expect(compile(`<main><Teleport to="body" disabled><p>x</p></Teleport></main>`)).toEqual([]);
  });
});
