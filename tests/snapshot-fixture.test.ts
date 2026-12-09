// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, renderDocument, type ComponentDefinition } from "resuxjs/runtime";
import { SNAPSHOT_JSON_ID } from "../src/runtime/snapshot.js";

// The risk in a snapshot is two derivations of one number: the component computes it one way, the declaration names
// a storage path another way, and a shape change in one leaves the page showing a stale or wrong value with nothing
// failing. This fixture ties them together. The app has one derivation, the component renders its result, and the
// page declares the same two paths of the same stored object. The test then asserts the snapshot output equals the
// component's own output for the same state, so a shape change breaks a test.

const STORE_KEY = "nun-cart";

type Line = { price: number };

// The app's one derivation of the two numbers the page shows.
function deriveCart(items: Line[]): { count: number; totalLabel: string } {
  return {
    count: items.length,
    totalLabel: `EGP ${items.reduce((sum, line) => sum + line.price, 0)}`,
  };
}

let items: Line[] = [];

const page: ComponentDefinition = defineComponent({
  id: "snapshot-fixture-page",
  handlers: [],
  async script() {
    return deriveCart(items);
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
        children: [{ type: "interpolation", expression: "count", bindingId: "b0" }],
      },
      {
        type: "element",
        tag: "span",
        attrs: [{ kind: "static", name: "id", value: "cart-total" }],
        events: [],
        children: [{ type: "interpolation", expression: "totalLabel", bindingId: "b1" }],
      },
      // The snapshot's own case: plain server-rendered markup that nothing patches. The two nodes above are bound, and
      // the runtime writes them from the state it resumed with, so a snapshot must not target them (see the last test).
      {
        type: "element",
        tag: "span",
        attrs: [{ kind: "static", name: "id", value: "cart-count-static" }],
        events: [],
        children: [{ type: "text", value: "0" }],
      },
      {
        type: "element",
        tag: "span",
        attrs: [{ kind: "static", name: "id", value: "cart-total-static" }],
        events: [],
        children: [{ type: "text", value: "EGP 0" }],
      },
    ],
  }],
});

// The good case targets static markup. The bound badge is declared separately, because it is the case the warning is
// for: the runtime patches that node, so a snapshot there would be written and then put back.
const pageMeta = {
  snapshot: [
    { key: STORE_KEY, path: "count", target: "#cart-count-static" },
    { key: STORE_KEY, path: "totalLabel", target: "#cart-total-static" },
  ],
};

const boundBadgeMeta = {
  snapshot: [{ key: STORE_KEY, path: "count", target: "#cart-badge" }],
};

async function renderPage(meta: unknown = pageMeta, routePath = "/cart"): Promise<string> {
  const result = await renderApp({ page, route: { path: routePath, params: {}, query: {} }, pageMeta: meta });
  return renderDocument(result, "Cart");
}

function runProgram(html: string): void {
  document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, "");
  const program = Array.from(document.querySelectorAll("script"))
    .find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
  expect(program?.textContent).toBeTruthy();
  new Function(program!.textContent!)();
}

const text = (id: string) => document.getElementById(id)?.textContent;

describe("a snapshot matches what the component itself computes", () => {
  it("shows the same numbers as the component for the same stored state", async () => {
    const cart: Line[] = [{ price: 120 }, { price: 120 }, { price: 45 }];

    // What the component renders when it is the one that reads the state.
    items = cart;
    const fromComponent = await renderPage();
    runProgram(fromComponent);
    const componentCount = text("cart-badge");
    const componentTotal = text("cart-total");
    expect(componentCount).toBe("3");
    expect(componentTotal).toBe("EGP 285");

    // What the snapshot shows when the component has not run at all: the server rendered an empty cart.
    items = [];
    const withSnapshot = await renderPage();
    localStorage.setItem(STORE_KEY, JSON.stringify(deriveCart(cart)));
    runProgram(withSnapshot);

    expect(text("cart-count-static")).toBe(componentCount);
    expect(text("cart-total-static")).toBe(componentTotal);
  }, 30000);

  it("leaves the server value when the store holds a shape the declaration cannot walk", async () => {
    items = [];
    const html = await renderPage();
    // The store changed shape: the count now lives under a nested object the declaration does not name.
    localStorage.setItem(STORE_KEY, JSON.stringify({ count: { value: 9 }, totalLabel: "EGP 999" }));
    runProgram(html);

    expect(text("cart-count-static")).toBe("0");
    expect(text("cart-total-static")).toBe("EGP 999");
  }, 30000);

  it("keeps the payload out of the block, so the block carries only what it needs", async () => {
    items = [];
    const html = await renderPage();
    const jsonStart = html.indexOf(`id="${SNAPSHOT_JSON_ID}"`);
    const block = html.slice(jsonStart, html.indexOf("</script>", jsonStart));
    expect(block).toContain(STORE_KEY);
    expect(block).not.toContain("EGP 285");
    // Two entries of declarations only: no rendered values, no state, nothing from the payload.
    expect(block.length).toBeLessThan(300);
  }, 30000);

  it("says nothing about a declared target the program can seed", async () => {
    // A text-bound target whose path the resumed state carries is seeded: the declaration works, so it is not reported.
    // This page has no client work and emits no payload, so the path check answers "unknown" and stays quiet; the
    // missing-path case is asserted against findSnapshotTargetConflicts in snapshot-target-conflicts.test.ts.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    items = [];
    const html = await renderPage(boundBadgeMeta, "/cart-bound-badge");
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    error.mockRestore();
    expect(html).toContain("data-rx-text=");
    expect(message).not.toContain("#cart-badge");
  }, 30000);

});
