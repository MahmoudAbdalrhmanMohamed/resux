import { describe, expect, it } from "vitest";
import { renderClientPatches, type TemplateNode } from "../src/runtime/index.js";

// A v-if condition is an expression, so it can be impure. collectPatches read it once for the block's keys and then
// called renderTemplateNode, which read it again: a condition that answered differently the second time produced a patch
// whose keys said "the branch was taken" while its value was the empty render, or the reverse. The async render path
// already reads it once and renders the node with `if` removed; this pins the payload builder to the same shape.

function patchFor(answer: (call: number) => boolean) {
  let calls = 0;
  const scope = {
    bump: () => {
      calls += 1;
      return answer(calls);
    },
  };
  const template = [
    {
      type: "element",
      tag: "div",
      attrs: [{ name: "key", kind: "static", value: "a" }],
      if: { blockId: "block-1", expression: "bump()" },
      events: [],
      children: [{ type: "text", value: "hello" }],
    },
  ] as unknown as TemplateNode[];
  const patches = renderClientPatches(template, scope as never, "s1");
  return { patch: patches[0] as unknown as { keys?: string[]; value?: unknown }, calls: () => calls };
}

describe("server: a v-if block's condition is read once, and both keys and value follow it", () => {
  it("takes one branch for both when the condition flips between reads", () => {
    // True on the first read, false on every later one. With two reads the keys say "taken" and the value says
    // "not taken", which is a block that never existed.
    const { patch, calls } = patchFor((call) => call === 1);
    expect(patch.keys).toEqual(["a"]);
    expect(String(patch.value)).toContain("hello");
    expect(calls(), "the condition should be read once").toBe(1);
  });

  it("reports no keys and no value when the branch is not taken", () => {
    const { patch, calls } = patchFor(() => false);
    expect(patch.keys).toEqual([]);
    expect(String(patch.value)).toBe("");
    expect(calls()).toBe(1);
  });
});
