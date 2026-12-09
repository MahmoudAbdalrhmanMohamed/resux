// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, renderDocument, type ComponentDefinition } from "resuxjs/runtime";

const STORE_KEY = "nun-cart";

function pageWith(children: unknown[]): ComponentDefinition {
  return defineComponent({
    id: "snapshot-warning-page",
    handlers: ["buy"],
    async script() {
      return { count: 0 };
    },
    template: [{
      type: "element",
      tag: "main",
      attrs: [],
      events: [],
      children: [
        ...children,
        // One resumable handler, so the page emits the payload the path check reads. A page with no client work has no
        // payload and nothing to resume, so there is no path to lose.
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
}

/** A page whose own state is in the payload, which is what the path check has to read. */
function statePage(children: unknown[]): ComponentDefinition {
  return defineComponent({
    id: "snapshot-warning-state-page",
    handlers: ["buy"],
    async script(ctx) {
      const count = ctx.useState("count", () => 0);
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
        ...children,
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
}

async function renderStatePage(children: unknown[], routePath: string, meta: unknown): Promise<string> {
  const result = await renderApp({
    page: statePage(children),
    route: { path: routePath, params: {}, query: {} },
    pageMeta: meta,
  });
  return renderDocument(result, "Cart");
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
  it("says nothing about a text-bound target the program can seed", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await renderWith([boundBadge], "/cart-bound");
    // The target really is text-bound in this markup: the program seeds that node and the state the page resumes with,
    // so the declaration works and there is nothing to report.
    expect(html).toContain('data-rx-text="');
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(message).not.toContain("/cart-bound");
    expect(message).not.toContain("#cart-badge");
  }, 30000);

  it("reports a route once, not on every render", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const unchecked = { snapshot: [{ key: STORE_KEY, path: "count", target: ".badge" }] };
    await renderWith([boundBadge], "/cart-once", unchecked);
    await renderWith([boundBadge], "/cart-once", unchecked);
    const matching = error.mock.calls.filter((call) => String(call[0]).includes("/cart-once"));
    expect(matching).toHaveLength(1);
  }, 30000);

  it("reports a declared path the resumed state does not carry, through the rendered document", async () => {
    // The payload is written into the body after the ownership check runs, so a check that searched the app markup for
    // it would answer "unknown" for every target and this test is what catches that.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await renderStatePage([boundBadge], "/cart-absent-path", {
      snapshot: [{ key: STORE_KEY, path: "noSuchPath", target: "#cart-badge" }],
    });
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(html).toContain('id="__rx_payload"');
    expect(message).toContain("/cart-absent-path");
    expect(message).toContain("#cart-badge");
    expect(message).toContain("does not carry the declared path");
  }, 30000);

  it("says nothing when the resumed state carries the declared path", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderStatePage([boundBadge], "/cart-present-path", pageMeta);
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(message).not.toContain("#cart-badge");
  }, 30000);

  it("stays quiet when the resumed state carries nothing to judge the path against", async () => {
    // A page whose state lives elsewhere (a store that hydrates itself) resumes with an empty scope state. That is not
    // evidence the path is wrong, so the check answers "unknown" and a declaration that works is not told it is wrong.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await renderWith([boundBadge], "/cart-empty-state", {
      snapshot: [{ key: STORE_KEY, path: "noSuchPath", target: "#cart-badge" }],
    });
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(html).toContain('id="__rx_payload"');
    expect(message).toBe("");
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
    await renderWith([boundBadge], "/cart-changing", { snapshot: [{ key: STORE_KEY, path: "count", target: "[data-x]" }] });
    const after = error.mock.calls.filter((call) => String(call[0]).includes("[data-x]"));
    expect(after).toHaveLength(1);
  }, 30000);

  it("reports when the same declarations are clean on one render and owned on the next", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await renderWith([staticBadge], "/cart-conditional");
    const before = error.mock.calls.filter((call) => String(call[0]).includes("/cart-conditional"));
    expect(before).toHaveLength(0);
    await renderWith([boundBadge], "/cart-conditional", { snapshot: [{ key: STORE_KEY, path: "count", target: ".badge" }] });
    const after = error.mock.calls.filter((call) => String(call[0]).includes("/cart-conditional"));
    expect(after).toHaveLength(1);
    expect(String(after[0][0])).toContain(".badge");
  }, 30000);

  it("says nothing about a target the runtime does not patch", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = await renderWith([staticBadge], "/cart-static");
    expect(html).toContain('id="cart-badge"');
    const message = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(message).not.toContain("#cart-badge");
  }, 30000);
});
