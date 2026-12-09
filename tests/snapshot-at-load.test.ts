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
    // The program is the fixed cost every declared page pays; the block adds the JSON for its entries.
    expect(Buffer.byteLength(program, "utf8")).toBeLessThan(900);
    expect(Buffer.byteLength(block, "utf8")).toBeLessThan(1100);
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
