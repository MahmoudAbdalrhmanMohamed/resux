// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, renderDocument, type ComponentDefinition } from "resuxjs/runtime";

const STORE_KEY = "nun-cart";

function pageWith(children: unknown[]): ComponentDefinition {
  return defineComponent({
    id: "snapshot-warning-page",
    handlers: [],
    async script() {
      return { count: 0 };
    },
    template: [{
      type: "element",
      tag: "main",
      attrs: [],
      events: [],
      children,
    }],
  });
}

const boundBadge = {
  type: "element",
  tag: "span",
  attrs: [{ kind: "static", name: "id", value: "cart-badge" }],
  events: [],
  children: [{ type: "interpolation", expression: "count", bindingId: "b0" }],
};

const staticBadge = {
  type: "element",
  tag: "span",
  attrs: [
    { kind: "static", name: "id", value: "cart-badge" },
    { kind: "static", name: "data-static", value: "yes" },
  ],
  events: [],
  children: [{ type: "text", value: "0" }],
};

const pageMeta = { snapshot: [{ key: STORE_KEY, path: "count", target: "#cart-badge" }] };

async function renderWith(children: unknown[], routePath: string, meta: unknown = pageMeta): Promise<string> {
  const result = await renderApp({
    page: pageWith(children),
    route: { path: routePath, params: {}, query: {} },
    pageMeta: meta,
  });
  return renderDocument(result, "Cart");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a snapshot target the runtime owns is reported", () => {
  it("names the target and the text binding it sits in", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderWith([boundBadge], "/cart-bound");
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(message).toContain("/cart-bound");
    expect(message).toContain("#cart-badge");
    expect(message).toContain("text binding");
    expect(message).toContain("resumeAtLoad");
  }, 30000);

  it("reports a route once, not on every render", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderWith([boundBadge], "/cart-once");
    await renderWith([boundBadge], "/cart-once");
    const matching = error.mock.calls.filter((call) => String(call[0]).includes("/cart-once"));
    expect(matching).toHaveLength(1);
  }, 30000);

  it("says a selector it cannot check could not be checked", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderWith([boundBadge], "/cart-unchecked", { snapshot: [{ key: STORE_KEY, path: "count", target: ".badge" }] });
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(message).toContain("/cart-unchecked");
    expect(message).toContain(".badge");
    expect(message).toContain("cannot be checked");
  }, 30000);

  it("reports again when a route changes the declarations it carries", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderWith([boundBadge], "/cart-changing", { snapshot: [{ key: STORE_KEY, path: "count", target: ".badge" }] });
    const before = error.mock.calls.filter((call) => String(call[0]).includes(".badge"));
    expect(before).toHaveLength(1);
    await renderWith([boundBadge], "/cart-changing");
    const after = error.mock.calls.filter((call) => String(call[0]).includes("#cart-badge"));
    expect(after).toHaveLength(1);
  }, 30000);

  it("reports when the same declarations are clean on one render and owned on the next", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderWith([staticBadge], "/cart-conditional");
    const before = error.mock.calls.filter((call) => String(call[0]).includes("/cart-conditional"));
    expect(before).toHaveLength(0);
    await renderWith([boundBadge], "/cart-conditional");
    const after = error.mock.calls.filter((call) => String(call[0]).includes("/cart-conditional"));
    expect(after).toHaveLength(1);
    expect(String(after[0][0])).toContain("#cart-badge");
  }, 30000);

  it("says nothing about a target the runtime does not patch", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await renderWith([staticBadge], "/cart-static");
    expect(html).toContain('id="cart-badge"');
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(message).not.toContain("#cart-badge");
  }, 30000);
});
