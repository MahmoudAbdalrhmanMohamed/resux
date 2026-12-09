import { describe, expect, it } from "vitest";
import { findSnapshotTargetConflicts, type SnapshotEntry } from "../src/runtime/snapshot.js";

const entry = (target: string): SnapshotEntry => ({ key: "nun-cart", path: "count", target });

describe("snapshot target ownership", () => {
  it("says nothing about a target in plain static markup", () => {
    const html = `<div id="__resux"><header><span id="cart-badge">0</span></header></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("names the island that owns a target inside its server-rendered container", () => {
    const html = `<div id="__resux"><div data-rx-vue-island="CartBadge" data-rx-vue-trigger="immediate">`
      + `<span id="cart-badge">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "island", island: "CartBadge" },
    ]);
  });

  it("treats the island container itself as owned", () => {
    const html = `<div id="__resux"><div id="cart-badge" data-rx-vue-island="CartBadge">0</div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "island", island: "CartBadge" },
    ]);
  });

  it("stops at the end of the island, so a sibling after it is static markup again", () => {
    const html = `<div id="__resux"><div data-rx-vue-island="CartBadge"><b id="inner">1</b></div>`
      + `<span id="cart-badge">0</span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
    expect(findSnapshotTargetConflicts(html, [entry("#inner")])).toHaveLength(1);
  });

  it("names a target the runtime patches through a text binding", () => {
    const html = `<div id="__resux"><header><span id="cart-badge" data-rx-text="s2:b0">0</span></header></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding" },
    ]);
  });

  it("names a target that only contains the binding the runtime patches", () => {
    const html = `<div id="__resux"><div id="cart-badge"><span data-rx-text="s2:b0">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding" },
    ]);
  });

  it("ignores a selector it cannot resolve against the output instead of guessing", () => {
    const html = `<div id="__resux"><div data-rx-vue-island="CartBadge"><span class="badge">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry(".badge")])).toEqual([]);
  });

  it("does not read markup out of a script body", () => {
    const html = `<div id="__resux"><script>var s = '<span id="cart-badge" data-rx-text="s2:b0">0</span>';</script>`
      + `<span id="cart-badge">0</span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });
});
