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

  it("reports every target it cannot resolve, rather than saying nothing", () => {
    const html = `<div id="__resux"><div data-rx-vue-island="CartBadge"><span class="badge" id="b">0</span></div></div>`;
    for (const target of [".badge", '[data-x="1"]']) {
      expect(findSnapshotTargetConflicts(html, [entry(target)])).toEqual([
        { target, owner: "unchecked" },
      ]);
    }
  });

  it("resolves the trailing id of a compound selector", () => {
    const html = `<div id="__resux"><div data-rx-vue-island="CartBadge"><span class="badge" id="b">0</span></div></div>`;
    for (const target of ["span#b", "#__resux #b"]) {
      expect(findSnapshotTargetConflicts(html, [entry(target)])).toEqual([
        { target, owner: "island", island: "CartBadge" },
      ]);
    }
  });

  it("resolves a target in a document where the same id also appears as text in a script", () => {
    const html = `<div id="__resux"><script>var s = '<span id="cart-badge" data-rx-text="s2:b0">0</span>';</script>`
      + `<header><span id="cart-badge" data-rx-text="s3:b0">0</span></header></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding" },
    ]);
  });

  it("still reports the targets it can resolve when another cannot be checked", () => {
    const html = `<div id="__resux"><span id="cart-badge" data-rx-text="s2:b0">0</span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge"), entry(".badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding" },
      { target: ".badge", owner: "unchecked" },
    ]);
  });

  it("reads the binding attribute whatever its case", () => {
    const html = `<div id="__resux"><span id="cart-badge" DATA-RX-TEXT="s2:b0">0</span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding" },
    ]);
  });

  it("does not take a longer attribute name for the binding", () => {
    const html = `<div id="__resux"><div id="cart-badge"><span data-rx-textual="yes">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("does not read markup out of a script body", () => {
    const html = `<div id="__resux"><script>var s = '<span id="cart-badge" data-rx-text="s2:b0">0</span>';</script>`
      + `<span id="cart-badge">0</span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });
});
