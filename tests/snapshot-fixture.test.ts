// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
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
    ],
  }],
});

const pageMeta = {
  snapshot: [
    { key: STORE_KEY, path: "count", target: "#cart-badge" },
    { key: STORE_KEY, path: "totalLabel", target: "#cart-total" },
  ],
};

async function renderPage(): Promise<string> {
  const result = await renderApp({ page, route: { path: "/cart", params: {}, query: {} }, pageMeta });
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

    expect(text("cart-badge")).toBe(componentCount);
    expect(text("cart-total")).toBe(componentTotal);
  }, 30000);

  it("leaves the server value when the store holds a shape the declaration cannot walk", async () => {
    items = [];
    const html = await renderPage();
    // The store changed shape: the count now lives under a nested object the declaration does not name.
    localStorage.setItem(STORE_KEY, JSON.stringify({ count: { value: 9 }, totalLabel: "EGP 999" }));
    runProgram(html);

    expect(text("cart-badge")).toBe("0");
    expect(text("cart-total")).toBe("EGP 999");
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
});
