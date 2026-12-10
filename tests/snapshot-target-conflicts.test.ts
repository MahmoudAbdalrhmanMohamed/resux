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

  it("finds a target whose own attribute holds a tag-like string", () => {
    // The id offset's lastIndexOf("<") lands inside title's value, so a walker that guesses the tag start parses
    // `<div>` as the element and never matches the real span. Hand-authored because Resux escapes attribute values.
    const html = `<div id="__resux"><div data-rx-vue-island="CartBadge">`
      + `<span title="<div>" id="cart-badge">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "island", island: "CartBadge" },
    ]);
  });

  it("still finds the island above a target whose ancestor attribute holds a closing tag", () => {
    // The backward scan that looks for ancestors hits the "</div>" inside title's value. Read as a real closing tag it
    // cancels the island above, and the target is reported as static markup instead of owned.
    const html = `<div id="__resux"><div data-rx-vue-island="CartBadge" title="</div>">`
      + `<span id="cart-badge">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "island", island: "CartBadge" },
    ]);
  });

  it("keeps walking a target whose subtree holds a raw-text body with a closing tag", () => {
    // The script body contains "</span>". A walker that treats every "<" as a tag ends the subtree there and misses
    // both bindings, which is the silence this check exists to prevent.
    const html = `<div id="__resux"><span id="cart-badge"><script>var s = "</span>";</script>`
      + `<span data-rx-text="s2:b0">0</span><span data-rx-text="s2:b1">0</span></span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding", shape: "multiple-bindings" },
    ]);
  });

  it("says nothing about a text-bound target the program can seed", () => {
    const html = `<div id="__resux"><header><span id="cart-badge" data-rx-text="s2:b0">0</span></header></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("names a binding node that holds markup as well as text", () => {
    const html = `<div id="__resux"><span id="cart-badge" data-rx-text="s2:b0">0<b>x</b></span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding", shape: "mixed-content" },
    ]);
  });

  it("does not call a comment inside the binding node mixed content", () => {
    // A comment holds no element, so a write loses nothing a patch needs.
    const html = `<div id="__resux"><span id="cart-badge" data-rx-text="s2:b0"><!-- count -->0</span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("names a target with more than one binding, since only the first can be seeded", () => {
    const html = `<div id="__resux"><div id="cart-badge"><span data-rx-text="s2:b0">0</span>`
      + `<span data-rx-text="s2:b1">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding", shape: "multiple-bindings" },
    ]);
  });

  it("says nothing about a raw-text host the program can seed", () => {
    // A raw-text element target is skipped by the raw-text guard before this check runs, so the attribute is
    // exercised on an element the walker can see. The program looks for both markers, so the host shape is seeded.
    const html = `<div id="__resux"><div id="cart-badge" data-rx-text-host="s2:b0">0</div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("says nothing when the resumed state already carries the declared path", () => {
    const html = `<div id="__resux"><span id="cart-badge" data-rx-text="s2:b0">0</span>`
      + `<script type="application/json" id="__rx_payload">{"scopes":{"s2":{"state":{"count":1}}}}</script></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("names a text binding whose declared path the resumed state does not carry", () => {
    // The program seeds only a path the state already has, so this declaration writes the value and then loses it.
    const html = `<div id="__resux"><span id="cart-badge" data-rx-text="s2:b0">0</span>`
      + `<script type="application/json" id="__rx_payload">{"scopes":{"s2":{"state":{"total":1}}}}</script></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding" },
    ]);
  });

  it("says nothing about a target that only contains a binding the program can seed", () => {
    const html = `<div id="__resux"><div id="cart-badge"><span data-rx-text="s2:b0">0</span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("still reports a target whose contained binding holds markup", () => {
    const html = `<div id="__resux"><div id="cart-badge"><span data-rx-text="s2:b0"><b>0</b></span></div></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding", shape: "mixed-content" },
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
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([]);
  });

  it("still reports the targets it can resolve when another cannot be checked", () => {
    const html = `<div id="__resux"><span id="cart-badge" data-rx-text="s2:b0">0<b>x</b></span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge"), entry(".badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding", shape: "mixed-content" },
      { target: ".badge", owner: "unchecked" },
    ]);
  });

  it("reads the binding attribute whatever its case", () => {
    const html = `<div id="__resux"><span id="cart-badge" DATA-RX-TEXT="s2:b0">0<b>x</b></span></div>`;
    expect(findSnapshotTargetConflicts(html, [entry("#cart-badge")])).toEqual([
      { target: "#cart-badge", owner: "text-binding", shape: "mixed-content" },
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
