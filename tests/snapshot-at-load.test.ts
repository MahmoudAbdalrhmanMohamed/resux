// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { defineComponent, renderApp, renderDocument, type ComponentDefinition } from "resuxjs/runtime";
import {
  getSnapshotCspHash,
  getStaticSnapshotSource,
  normalizeSnapshotEntries,
  renderSnapshotBlock,
  SNAPSHOT_JSON_ID,
} from "../src/runtime/snapshot.js";

// A page that declares persisted display state carries a small JSON block and one fixed program at the end of the
// body. The program reads the storage key, walks the path and writes text into the target, before first paint. It
// boots nothing and attaches nothing, and a page that declares nothing pays zero bytes.

const run = (html: string) => {
  document.body.innerHTML = html;
  // The program is an inline script, so it runs as one: evaluate the exact text the page ships.
  new Function(getStaticSnapshotSource())();
};

describe("a declared snapshot is corrected before first paint", () => {
  it("writes the stored value into the declared element", () => {
    localStorage.setItem("nun-cart", JSON.stringify({ count: 3, totalLabel: "EGP 240" }));
    run(`<div id="badge">0</div><div id="total">EGP 0</div>`
      + renderSnapshotBlock([
        { key: "nun-cart", path: "count", target: "#badge" },
        { key: "nun-cart", path: "totalLabel", target: "#total" },
      ]));

    expect(document.getElementById("badge")?.textContent).toBe("3");
    expect(document.getElementById("total")?.textContent).toBe("EGP 240");
  });

  it("keeps the server value when the stored JSON is corrupt", () => {
    localStorage.setItem("nun-cart", "{not json");
    run(`<div id="badge">server</div>` + renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#badge" }]));

    expect(document.getElementById("badge")?.textContent).toBe("server");
  });

  it("keeps the server value when the path is missing or the value is not displayable", () => {
    localStorage.setItem("nun-cart", JSON.stringify({ count: { nested: 1 } }));
    run(`<div id="badge">server</div><div id="other">server</div>`
      + renderSnapshotBlock([
        { key: "nun-cart", path: "count", target: "#badge" },
        { key: "nun-cart", path: "absent", target: "#other" },
      ]));

    expect(document.getElementById("badge")?.textContent).toBe("server");
    expect(document.getElementById("other")?.textContent).toBe("server");
  });

  it("does not throw when a declared target is not in the document", () => {
    localStorage.setItem("nun-cart", JSON.stringify({ count: 3 }));
    expect(() => run(`<div id="badge">0</div>`
      + renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#missing" }]))).not.toThrow();
  });

  it("never turns a stored value into markup", () => {
    localStorage.setItem("nun-cart", JSON.stringify({ count: "<img src=x onerror=alert(1)>" }));
    run(`<div id="badge">0</div>` + renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#badge" }]));

    expect(document.querySelector("#badge img")).toBeNull();
    expect(document.getElementById("badge")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("runs only when the target exists, which is why it is emitted at the end of the body", () => {
    // The block is emitted after the app markup, so the program sees every declared element. If it were emitted
    // before them, this run would find nothing and silently leave the server value in place.
    localStorage.setItem("nun-cart", JSON.stringify({ count: 3 }));
    const block = renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#badge" }]);
    const page = `<div id="app"><span id="badge">0</span></div>${block}`;

    // Everything before the program has been parsed, which is the guarantee the placement gives.
    const beforeProgram = page.slice(0, page.indexOf("<script"));
    expect(beforeProgram).toContain('id="badge"');
    run(page);
    expect(document.getElementById("badge")?.textContent).toBe("3");
  });
});

describe("the block itself", () => {
  it("is empty for a page that declares nothing", () => {
    expect(renderSnapshotBlock([])).toBe("");
  });

  it("drops entries the program could not use instead of emitting a no-op", () => {
    expect(normalizeSnapshotEntries(undefined)).toEqual([]);
    expect(normalizeSnapshotEntries([
      { key: "ok", path: "a.b", target: "#x" },
      { key: "", path: "a", target: "#x" },
      { key: "ok", path: "a b", target: "#x" },
      { key: "ok", path: "a", target: "" },
      null,
    ])).toEqual([{ key: "ok", path: "a.b", target: "#x" }]);
  });

  it("escapes anything in a declaration that could end the script element", () => {
    const block = renderSnapshotBlock([{ key: "</script><b>", path: "a", target: "#x" }]);
    expect(block).not.toContain("</script><b>");
    expect(block).toContain("\\u003c");
  });

  it("carries one program that a single CSP hash covers", () => {
    const first = renderSnapshotBlock([{ key: "a", path: "b", target: "#c" }]);
    const second = renderSnapshotBlock([{ key: "z", path: "y.x", target: "#w" }, { key: "q", path: "r", target: "#s" }]);
    const scriptOf = (block: string) => block.slice(block.indexOf("<script>") + "<script>".length, block.lastIndexOf("</script>"));
    expect(scriptOf(first)).toBe(scriptOf(second));

    const expected = `'sha256-${createHash("sha256").update(getStaticSnapshotSource(), "utf8").digest("base64")}'`;
    expect(getSnapshotCspHash()).toBe(expected);
  });

  it("stays inside the byte budget", () => {
    const program = getStaticSnapshotSource();
    const block = renderSnapshotBlock([{ key: "nun-cart", path: "count", target: "#cart-badge" }]);
    // The program is the fixed cost every declared page pays; the block adds the JSON for its entries. Seeding the
    // state a text-bound target resumes with, rather than taking its text node over, is what keeps that target live
    // after first paint, and it is +784 bytes over the 699 the program was before the seeding work: 1483 measured after the first pass and 1556 after the guards.
    expect(Buffer.byteLength(program, "utf8")).toBeLessThan(1650);
    expect(Buffer.byteLength(block, "utf8")).toBeLessThan(1800);
    expect(block).toContain(SNAPSHOT_JSON_ID);
  });
});

describe("the render path puts the block where the program needs it", () => {
  const page: ComponentDefinition = defineComponent({
    id: "snapshot-badge-page",
    handlers: [],
    async script() {
      return {};
    },
    template: [{
      type: "element",
      tag: "main",
      attrs: [],
      events: [],
      children: [{
        type: "element",
        tag: "span",
        attrs: [{ kind: "static", name: "id", value: "cart-badge" }],
        events: [],
        children: [{ type: "text", value: "0" }],
      }],
    }],
  });

  it("emits the block after the app markup, and the program corrects the value", async () => {
    const result = await renderApp({
      page,
      route: { path: "/cart", params: {}, query: {} },
      pageMeta: { snapshot: [{ key: "nun-cart", path: "count", target: "#cart-badge" }] },
    });
    const html = renderDocument(result, "Cart");

    expect(html.indexOf('id="cart-badge"')).toBeGreaterThan(-1);
    expect(html.indexOf(`id="${SNAPSHOT_JSON_ID}"`)).toBeGreaterThan(html.indexOf('id="cart-badge"'));
    expect(html.indexOf("</body>")).toBeGreaterThan(html.indexOf(`id="${SNAPSHOT_JSON_ID}"`));

    localStorage.setItem("nun-cart", JSON.stringify({ count: 7 }));
    document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, "");
    const inline = Array.from(document.querySelectorAll("script"))
      .find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
    expect(inline?.textContent).toBeTruthy();
    new Function(inline!.textContent!)();
    expect(document.getElementById("cart-badge")?.textContent).toBe("7");
  }, 30000);

  it("emits nothing for a page that declares no snapshot", async () => {
    const result = await renderApp({
      page,
      route: { path: "/cart", params: {}, query: {} },
    });
    const html = renderDocument(result, "Cart");

    expect(html).not.toContain(SNAPSHOT_JSON_ID);
    expect(html).not.toContain("localStorage.getItem");
  }, 30000);
});

describe("an app-level declaration covers every page", () => {
  const layoutPage: ComponentDefinition = defineComponent({
    id: "snapshot-layout-page",
    handlers: [],
    async script() {
      return {};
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
          attrs: [{ kind: "static", name: "id", value: "badge" }],
          events: [],
          children: [{ type: "text", value: "0" }],
        },
        {
          type: "element",
          tag: "span",
          attrs: [{ kind: "static", name: "id", value: "total" }],
          events: [],
          children: [{ type: "text", value: "none" }],
        },
      ],
    }],
  });

  const renderWith = async (options: { appSnapshot?: Array<{ key: string; path: string; target: string }>; snapshot?: Array<{ key: string; path: string; target: string }> }) => {
    const result = await renderApp({
      page: layoutPage,
      route: { path: "/cart", params: {}, query: {} },
      appSnapshot: options.appSnapshot,
      pageMeta: options.snapshot ? { snapshot: options.snapshot } : undefined,
    });
    return renderDocument(result, "Cart");
  };

  it("declares a badge once in the app, and the page pays nothing to repeat it", async () => {
    const html = await renderWith({ appSnapshot: [{ key: "nun-cart", path: "count", target: "#badge" }] });
    expect(html).toContain(SNAPSHOT_JSON_ID);

    localStorage.setItem("nun-cart", JSON.stringify({ count: 5 }));
    document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, "");
    const program = Array.from(document.querySelectorAll("script"))
      .find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
    new Function(program!.textContent!)();
    expect(document.getElementById("badge")?.textContent).toBe("5");
  }, 30000);

  it("lets a page entry win over an app entry for the same target, and keeps the others", async () => {
    const html = await renderWith({
      appSnapshot: [
        { key: "nun-cart", path: "count", target: "#badge" },
        { key: "nun-cart", path: "totalLabel", target: "#total" },
      ],
      snapshot: [{ key: "page-cart", path: "count", target: "#badge" }],
    });

    localStorage.setItem("nun-cart", JSON.stringify({ count: 5, totalLabel: "EGP 500" }));
    localStorage.setItem("page-cart", JSON.stringify({ count: 9 }));
    document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, "");
    const program = Array.from(document.querySelectorAll("script"))
      .find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
    new Function(program!.textContent!)();

    // The page's declaration for #badge replaced the app's, and the app's declaration for #total still applies.
    expect(document.getElementById("badge")?.textContent).toBe("9");
    expect(document.getElementById("total")?.textContent).toBe("EGP 500");
  }, 30000);
});

describe("the block survives the two failure modes a review found", () => {
  const page: ComponentDefinition = defineComponent({
    id: "snapshot-hardening-page",
    handlers: [],
    async script() {
      return {};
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
          attrs: [{ kind: "static", name: "id", value: "first" }],
          events: [],
          children: [{ type: "text", value: "server-1" }],
        },
        {
          type: "element",
          tag: "span",
          attrs: [{ kind: "static", name: "id", value: "second" }],
          events: [],
          children: [{ type: "text", value: "server-2" }],
        },
      ],
    }],
  });

  const render = async (options: { snapshot: Array<{ key: string; path: string; target: string }>; nonce?: string }) => {
    const result = await renderApp({
      page,
      route: { path: "/cart", params: {}, query: {} },
      pageMeta: { snapshot: options.snapshot },
    });
    return renderDocument(result, "Cart", { nonce: options.nonce });
  };

  const parse = (html: string) => {
    document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, "");
    return Array.from(document.querySelectorAll("script"));
  };

  const runProgram = (html: string) => {
    const program = parse(html).find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
    new Function(program!.textContent!)();
  };

  it("carries the same nonce the resume bootstrap gets, on both scripts", async () => {
    const html = await render({ snapshot: [{ key: "nun-cart", path: "count", target: "#first" }], nonce: "abc123" });
    const scripts = parse(html);

    const json = scripts.find((element) => element.getAttribute("id") === SNAPSHOT_JSON_ID);
    const program = scripts.find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
    // A nonce-based CSP blocks a bare script, which would leave the feature silently dead.
    expect(json?.getAttribute("nonce")).toBe("abc123");
    expect(program?.getAttribute("nonce")).toBe("abc123");
  }, 30000);

  it("costs only the entry whose selector the document cannot parse", async () => {
    const html = await render({
      snapshot: [
        { key: "nun-cart", path: "count", target: "#[[[not-a-selector" },
        { key: "nun-cart", path: "totalLabel", target: "#second" },
      ],
    });

    localStorage.setItem("nun-cart", JSON.stringify({ count: 5, totalLabel: "EGP 500" }));
    expect(() => runProgram(html)).not.toThrow();
    expect(document.getElementById("second")?.textContent).toBe("EGP 500");
  }, 30000);

  it("does not walk into the prototype chain", async () => {
    expect(normalizeSnapshotEntries([
      { key: "nun-cart", path: "__proto__.polluted", target: "#first" },
      { key: "nun-cart", path: "constructor.name", target: "#first" },
      { key: "nun-cart", path: "count", target: "#first" },
    ])).toEqual([{ key: "nun-cart", path: "count", target: "#first" }]);
  });
});

describe("a storage key that names a prototype member is read like any other", () => {
  const page: ComponentDefinition = defineComponent({
    id: "snapshot-prototype-key-page",
    handlers: [],
    async script() {
      return {};
    },
    template: [{
      type: "element",
      tag: "main",
      attrs: [],
      events: [],
      children: [{
        type: "element",
        tag: "span",
        attrs: [{ kind: "static", name: "id", value: "proto-badge" }],
        events: [],
        children: [{ type: "text", value: "0" }],
      }],
    }],
  });

  it("reads it instead of treating it as already cached", async () => {
    const result = await renderApp({
      page,
      route: { path: "/cart", params: {}, query: {} },
      pageMeta: { snapshot: [
        { key: "constructor", path: "count", target: "#proto-badge" },
        { key: "toString", path: "count", target: "#proto-badge" },
      ] },
    });
    const html = renderDocument(result, "Cart");
    localStorage.setItem("constructor", JSON.stringify({ count: 4 }));
    localStorage.setItem("toString", JSON.stringify({ count: 6 }));
    document.documentElement.innerHTML = html.replace(/^<!doctype html>/i, "");
    const program = Array.from(document.querySelectorAll("script"))
      .find((element) => !element.getAttribute("type") && element.textContent?.includes("localStorage"));
    new Function(program!.textContent!)();

    // A plain object cache treats both keys as present and reads neither, so the badge would keep the server value.
    expect(document.getElementById("proto-badge")?.textContent).toBe("6");
  }, 30000);
});
