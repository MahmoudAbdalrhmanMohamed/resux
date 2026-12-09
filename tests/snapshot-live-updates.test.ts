// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, renderDocument, type ComponentDefinition } from "resuxjs/runtime";
import { SNAPSHOT_JSON_ID, getStaticSnapshotSource, renderSnapshotBlock } from "../src/runtime/snapshot.js";
import { runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A declared snapshot seeds a value; it must not take the node the runtime patches out of the document. The runtime
// re-queries the DOM for a text patch, so a value written over the target's children removes the marked node and every
// later patch stops matching: the store's badge showed the stored count at first paint and then froze there while
// storage moved from 1 to 2 to 3. The program now writes into the marked node, whichever marker names it, and seeds the
// state the page resumes with.

const badgePage = (children: unknown[]): ComponentDefinition => defineComponent({
  id: "snapshot-live-page",
  handlers: ["buy"],
  async script(ctx) {
    const count = ctx.useState("count", () => 1);
    function buy() {
      count.value += 1;
    }
    return { count, buy };
  },
  template: [{
    type: "element",
    tag: "main",
    attrs: [],
    events: [],
    children: [
      {
        type: "element",
        tag: "span",
        attrs: [{ kind: "static", name: "id", value: "cart-badge" }],
        events: [],
        children,
      },
      {
        type: "element",
        tag: "button",
        attrs: [{ kind: "static", name: "id", value: "buy" }],
        events: [{ name: "click", handler: "buy" }],
        children: [{ type: "text", value: "Buy" }],
      },
    ],
  }],
});

const interpolation = [{ type: "interpolation", expression: "count.value", bindingId: "b0" }];

async function renderWith(children: unknown[]) {
  const result = await renderApp({
    page: badgePage(children),
    route: { path: "/cart", params: {}, query: {} },
    pageMeta: { snapshot: [{ key: "nun-cart", path: "count", target: "#cart-badge" }] },
  });
  return renderDocument(result, "Cart");
}

/** Loads the document, returns the snapshot program it carries. */
const loadDocument = (html: string) => {
  document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, "");
  const inline = Array.from(document.querySelectorAll("script"))
    .find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
  return inline?.textContent ?? "";
};

const payloadState = (scopeId: string) => {
  const payload = document.getElementById("__rx_payload")?.textContent;
  if (!payload) return undefined;
  return (JSON.parse(payload) as { scopes?: Record<string, { state?: Record<string, unknown> }> })
    .scopes?.[scopeId]?.state;
};

describe("a snapshot on a text-bound target keeps updating live", () => {
  it("keeps the marked node the runtime patches, and seeds the state it resumes with", async () => {
    const program = loadDocument(await renderWith(interpolation));
    expect(program).toBeTruthy();
    expect(document.getElementById(SNAPSHOT_JSON_ID)).toBeTruthy();
    expect(document.getElementById("__rx_payload")?.textContent).toBeTruthy();
    const badge = document.getElementById("cart-badge")!;
    // The runtime marks an inner span for a text binding, so the target wraps the node it patches.
    const marked = badge.querySelector("[data-rx-text]");
    expect(marked).toBeTruthy();
    const marker = marked!.getAttribute("data-rx-text")!;
    expect(badge.textContent).toBe("1");

    localStorage.setItem("nun-cart", JSON.stringify({ count: 5 }));
    new Function(program)();

    // First paint shows the stored value, and the marked node is still the one the runtime will re-query for.
    expect(badge.textContent).toBe("5");
    expect(badge.querySelector("[data-rx-text]")).toBe(marked);
    // The resumed state carries it too, so the next update continues from 5 rather than the server's 1.
    expect(payloadState(marker.split(":")[0])?.count).toBe(5);
  }, 30000);

  it("keeps a raw-text host and its marker", async () => {
    const program = loadDocument(await renderWith([
      { type: "element", tag: "textarea", attrs: [], events: [], children: interpolation },
    ]));
    const badge = document.getElementById("cart-badge")!;
    const host = badge.querySelector("[data-rx-text-host]");
    expect(host).toBeTruthy();
    const marker = host!.getAttribute("data-rx-text-host")!;

    localStorage.setItem("nun-cart", JSON.stringify({ count: 5 }));
    new Function(program)();

    expect(badge.querySelector("[data-rx-text-host]")).toBe(host);
    expect(host!.textContent).toBe("5");
    expect(payloadState(marker.split(":")[0])?.count).toBe(5);
  }, 30000);

  it("increments after a buy without a reload", async () => {
    const html = await renderWith(interpolation);
    const program = loadDocument(html);
    const body = document.body.innerHTML;
    const enc = encodeURIComponent;
    const out = await runClientEngineProbe(`
      document.body.innerHTML = decodeURIComponent("${enc(body)}");
      localStorage.setItem("nun-cart", JSON.stringify({ count: 5 }));
      new Function(decodeURIComponent("${enc(program)}"))();
      const before = document.getElementById("cart-badge").textContent;
      applyPatches("s0", [{ type: "text", id: "b0", value: "6" }]);
      t("badge", true, before + " -> " + document.getElementById("cart-badge").textContent);`);
    expect(out.find((entry) => entry.name === "badge")?.detail).toBe("5 -> 6");
  }, 30000);
});

describe("the snapshot program", () => {
  const payload = () => JSON.parse(document.getElementById("__rx_payload")!.textContent!) as {
    scopes: Record<string, { state: Record<string, unknown> | null }>;
  };

  it("does not invent a state key through the prototype", () => {
    // `toString` is on every object's prototype, so a guard written with `in` would treat it as declared and write it.
    document.body.innerHTML = renderSnapshotBlock([{ key: "nun-cart", path: "toString", target: "#cart-badge" }])
      + `<div id="__rx_payload">{"scopes":{"s0":{"state":{"count":1}}}}</div>`
      + `<span id="cart-badge"><span data-rx-text="s0:b0">1</span></span>`;
    localStorage.setItem("nun-cart", JSON.stringify({ toString: 7 }));
    new Function(getStaticSnapshotSource())();
    const state = payload().scopes.s0.state as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(state, "toString")).toBe(false);
    expect(state.count).toBe(1);
  });

  it("refuses to write an array's own length", () => {
    // `length` is an own property of an array and writing it truncates the state, so an array is never walked into.
    document.body.innerHTML = renderSnapshotBlock([{ key: "nun-cart", path: "length", target: "#cart-badge" }])
      + `<div id="__rx_payload">{"scopes":{"s0":{"state":[1,2,3]}}}</div>`
      + `<span id="cart-badge"><span data-rx-text="s0:b0">1</span></span>`;
    localStorage.setItem("nun-cart", JSON.stringify({ length: 1 }));
    new Function(getStaticSnapshotSource())();
    const state = payload().scopes.s0.state as unknown as number[];
    expect(state).toEqual([1, 2, 3]);
    expect(document.getElementById("cart-badge")!.textContent).toBe("1");
  });

  it("says nothing on a first visit, when the key has never been written", () => {
    // Every ordinary first page load has no stored key. That is not a problem to report, and a production console
    // would carry one warning per declared entry for it.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#cart-badge" }])
      + `<div id="__rx_payload">{"scopes":{"s0":{"state":{"count":1}}}}</div>`
      + `<span id="cart-badge"><span data-rx-text="s0:b0">1</span></span>`;
    localStorage.removeItem("nun-cart");
    new Function(getStaticSnapshotSource())();
    const message = warn.mock.calls.map((call) => String(call[0])).join("\n");
    warn.mockRestore();
    expect(message).toBe("");
    expect(document.getElementById("cart-badge")!.textContent).toBe("1");
  });

  it("says nothing when the stored value is null, which is a path with no value", () => {
    // The walk collapses null and absent into "nothing to write", so a stored null is the same case as a first visit:
    // the server value stands and there is nothing to report. A stored object is the case that warns.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#cart-badge" }])
      + `<div id="__rx_payload">{"scopes":{"s0":{"state":{"count":1}}}}</div>`
      + `<span id="cart-badge"><span data-rx-text="s0:b0">1</span></span>`;
    localStorage.setItem("nun-cart", "null");
    new Function(getStaticSnapshotSource())();
    const message = warn.mock.calls.map((call) => String(call[0])).join("\n");
    warn.mockRestore();
    expect(message).toBe("");
    expect(document.getElementById("cart-badge")!.textContent).toBe("1");
  });

  it("refuses to replace a structured state value with a scalar", () => {
    document.body.innerHTML = renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#cart-badge" }])
      + `<div id="__rx_payload">{"scopes":{"s0":{"state":{"count":{"value":1}}}}}</div>`
      + `<span id="cart-badge"><span data-rx-text="s0:b0">1</span></span>`;
    localStorage.setItem("nun-cart", JSON.stringify({ count: 5 }));
    new Function(getStaticSnapshotSource())();
    const state = payload().scopes.s0.state as { count: unknown };
    expect(state.count).toEqual({ value: 1 });
    // The display value is still the stored one; only the state seed is refused.
    expect(document.getElementById("cart-badge")!.textContent).toBe("5");
  });

  it("says so when the stored value is not a string, number or boolean", () => {
    // The program writes only a primitive, so an object in storage leaves the server value on screen. Nothing in the
    // rendered document can see that value, so the browser is the only place that can report it.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#cart-badge" }])
      + `<div id="__rx_payload">{"scopes":{"s0":{"state":{"count":1}}}}</div>`
      + `<span id="cart-badge"><span data-rx-text="s0:b0">1</span></span>`;
    localStorage.setItem("nun-cart", JSON.stringify({ count: { value: 5 } }));
    new Function(getStaticSnapshotSource())();
    const message = warn.mock.calls.map((call) => String(call[0])).join("\n");
    warn.mockRestore();
    expect(message).toContain("nun-cart");
    expect(message).toContain("does not hold a string, number or boolean");
    expect(document.getElementById("cart-badge")!.textContent).toBe("1");
  });

  it("survives a scope whose state is not an object, so the next entry still seeds", () => {
    document.body.innerHTML = renderSnapshotBlock([
      { key: "first", path: "count", target: "#one" },
      { key: "second", path: "count", target: "#two" },
    ])
      + `<div id="__rx_payload">{"scopes":{"s0":{"state":null},"s1":{"state":{"count":1}}}}</div>`
      + `<span id="one"><span data-rx-text="s0:b0">1</span></span>`
      + `<span id="two"><span data-rx-text="s1:b0">1</span></span>`;
    localStorage.setItem("first", JSON.stringify({ count: 9 }));
    localStorage.setItem("second", JSON.stringify({ count: 9 }));
    new Function(getStaticSnapshotSource())();
    expect(document.getElementById("two")!.textContent).toBe("9");
    expect((payload().scopes.s1.state as Record<string, unknown>).count).toBe(9);
  });
});
