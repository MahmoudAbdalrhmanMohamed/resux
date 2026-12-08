import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A v-for or v-if on a table row, cell or section used to render inside <span data-rx-block>. The HTML parser
// removes a span from a table, so the block lost its wrapper and later patches found nothing: rows never
// re-rendered. Those blocks now render inside a comment range (<!--rx-block:KEY--> ... <!--/rx-block-->).

const cell = (expression: string, bindingId: string): TemplateNode => ({
  type: "element", tag: "td", attrs: [], events: [], children: [{ type: "interpolation", expression, bindingId }],
});

const rowTemplate = (): TemplateNode[] => [{
  type: "element", tag: "table", attrs: [], events: [], children: [{
    type: "element", tag: "tbody", attrs: [], events: [], children: [{
      type: "element", tag: "tr", attrs: [{ kind: "dynamic", name: "key", value: "r" }], events: [],
      for: { source: "items.value", value: "r", blockId: "b0" },
      children: [cell("r", "b1")],
    }],
  }],
}];

async function serverRender(template: TemplateNode[], items: unknown[] = ["a", "b", "c"], extra: Record<string, unknown> = {}) {
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], template,
    async script(ctx) { return { items: ctx.ref(items), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, ctx.ref(v)])) }; },
  });
  return renderAppAsync({
    page, components: {}, modules: { p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("server output for blocks on table elements", () => {
  it("wraps tr blocks in a comment range, not a span", async () => {
    const { html } = await serverRender(rowTemplate());
    expect(html).toContain("<!--rx-block:s0:b0-->");
    expect(html).toContain("<!--/rx-block-->");
    expect(html).not.toContain('<span data-rx-block="s0:b0">');
    expect(html).toMatch(/<tbody><!--rx-block:s0:b0--><tr/);
    expect(html.match(/<tr[ >]/g)).toHaveLength(3);
  });

  it("uses a comment range for block-level and table tags, and a span only for an inline tag", async () => {
    const template: TemplateNode[] = [{
      type: "element", tag: "table", attrs: [], events: [], children: [{
        type: "element", tag: "tbody", attrs: [], events: [], children: [{
          type: "element", tag: "tr", attrs: [], events: [], if: { expression: "show.value", blockId: "b0" },
          children: [{ type: "element", tag: "td", attrs: [], events: [], if: { expression: "show.value", blockId: "b1" }, children: [{ type: "text", value: "x" }] }],
        }],
      }],
    }, {
      type: "element", tag: "ul", attrs: [], events: [], children: [{
        type: "element", tag: "li", attrs: [], events: [], for: { source: "items.value", value: "r", blockId: "b2" },
        children: [{ type: "interpolation", expression: "r", bindingId: "b3" }],
      }],
    }, {
      type: "element", tag: "p", attrs: [], events: [], children: [{
        type: "element", tag: "a", attrs: [], events: [], if: { expression: "show.value", blockId: "b4" },
        children: [{ type: "text", value: "y" }],
      }],
    }];
    const { html } = await serverRender(template, ["a"], { show: true });
    // The wrapper is chosen from the block's own tag and nothing else, so a block never changes wrapper when it
    // hides and shows. Block-level and table tags cannot sit in a span, so they get a comment range; only an
    // inline tag still uses the span.
    expect(html).toContain("<!--rx-block:s0:b0-->");
    expect(html).toContain("<!--rx-block:s0:b1-->");
    expect(html).toContain("<!--rx-block:s0:b2-->");
    expect(html.match(/<!--\/rx-block-->/g)).toHaveLength(3);
    expect(html).toContain('<span data-rx-block="s0:b4">');
  });
});

describe("client runtime: blocks on table elements", () => {
  async function setup(template: TemplateNode[], items: unknown[], extra: Record<string, unknown> = {}) {
    const { html, payload } = await serverRender(template, items, extra);
    return `
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(payload))}"));
      document.body.innerHTML = decodeURIComponent("${encodeURIComponent(html)}");
      const template = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(template))}"));
      const find = (nodes, id) => { for (const n of nodes) { if (n.for && n.for.blockId === id) return n; if (n.if && n.if.blockId === id) return n; const hit = n.children && find(n.children, id); if (hit) return hit; } return null; };
      const unwrap = (h) => h.slice(h.indexOf("-->") + 3, h.lastIndexOf("<!--/rx-block-->"));
      const render = (id, scope) => unwrap(renderNode(find(template, id), scope, {}, "", "s0", "p1"));
      const patch = async (id, scope) => { applyPatches("s0", [{ type: "block", id, value: render(id, scope) }]); await new Promise((r) => setTimeout(r, 20)); };
      const rows = () => Array.from(document.querySelectorAll("tbody tr")).map((r) => r.textContent.trim()).join(",");
      const markers = () => document.body.innerHTML.split("rx-block:").length - 1;
    `;
  }

  it("re-renders tr rows: filter, delete, add, empty to non-empty and back", async () => {
    const results = await runClientEngineProbe(`${await setup(rowTemplate(), ["a", "b", "c"])}
      t("server rows", rows() === "a,b,c", rows());
      const start = markers();
      await patch("b0", { items: { value: ["b"] } });
      t("filter", rows() === "b", rows());
      await patch("b0", { items: { value: ["a", "b", "c"] } });
      t("grow back", rows() === "a,b,c", rows());
      await patch("b0", { items: { value: ["a", "c"] } });
      t("delete", rows() === "a,c", rows());
      await patch("b0", { items: { value: ["a", "c", "d"] } });
      t("add", rows() === "a,c,d", rows());
      await patch("b0", { items: { value: [] } });
      t("empty", rows() === "", rows());
      await patch("b0", { items: { value: ["z"] } });
      t("empty to non-empty", rows() === "z", rows());
      t("markers stay in place", markers() === start, markers() + " vs " + start);
      t("rows stay inside the tbody", document.querySelectorAll("tbody > tr").length === 1, document.body.innerHTML);
    `);
    expectAllPass(results);
  });

  it("re-renders a v-for on tr that contains a v-for on td (nested ranges)", async () => {
    const template: TemplateNode[] = [{
      type: "element", tag: "table", attrs: [], events: [], children: [{
        type: "element", tag: "tbody", attrs: [], events: [], children: [{
          type: "element", tag: "tr", attrs: [], events: [], for: { source: "items.value", value: "r", blockId: "b0" },
          children: [{ type: "element", tag: "td", attrs: [], events: [], for: { source: "[r, r + 1]", value: "c", blockId: "b1" }, children: [{ type: "interpolation", expression: "c", bindingId: "b2" }] }],
        }],
      }],
    }];
    const results = await runClientEngineProbe(`${await setup(template, ["a", "b"])}
      t("server", rows() === "aa1,bb1", rows());
      t("one outer and two inner ranges", markers() === 3, markers());
      await patch("b0", { items: { value: ["x", "y", "z"] } });
      t("outer re-render", rows() === "xx1,yy1,zz1", rows());
      t("cells stay in their rows", Array.from(document.querySelectorAll("tbody tr")).every((r) => r.children.length === 2), document.body.innerHTML);
      t("markers rebuilt", markers() === 4, markers());
    `);
    expectAllPass(results);
  });

  it("toggles v-if on tr and on td", async () => {
    const template: TemplateNode[] = [{
      type: "element", tag: "table", attrs: [], events: [], children: [{
        type: "element", tag: "tbody", attrs: [], events: [], children: [
          { type: "element", tag: "tr", attrs: [], events: [], if: { expression: "show.value", blockId: "b0" }, children: [
            { type: "element", tag: "td", attrs: [], events: [], children: [{ type: "text", value: "one" }] },
            { type: "element", tag: "td", attrs: [], events: [], if: { expression: "extra.value", blockId: "b1" }, children: [{ type: "text", value: "two" }] },
          ] },
          { type: "element", tag: "tr", attrs: [], events: [], children: [{ type: "element", tag: "td", attrs: [], events: [], children: [{ type: "text", value: "fixed" }] }] },
        ],
      }],
    }];
    const results = await runClientEngineProbe(`${await setup(template, [], { show: true, extra: false })}
      t("server", rows() === "one,fixed", rows());
      await patch("b0", { show: { value: false }, extra: { value: false } });
      t("v-if tr off", rows() === "fixed", rows());
      await patch("b0", { show: { value: true }, extra: { value: true } });
      t("v-if tr on", rows() === "onetwo,fixed", rows());
      t("rows stay in tbody", document.querySelectorAll("tbody > tr").length === 2, document.body.innerHTML);
    `);
    expectAllPass(results);
  });

  it("keeps a keyed component's state inside a tr block across re-renders", async () => {
    const itemTemplate: TemplateNode[] = [{
      type: "element", tag: "button", attrs: [{ kind: "static", name: "class", value: "bb" }], events: [{ name: "click", handler: "inc" }],
      children: [{ type: "interpolation", expression: "n.value", bindingId: "b0" }, { type: "text", value: ":" }, { type: "interpolation", expression: "label", bindingId: "b1" }],
    }];
    const item = defineComponent({
      id: "m1", name: "Item", file: "Item.vue", handlers: ["inc"], template: itemTemplate,
      async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc, label: (ctx.props as { label: string }).label }; },
    });
    const template: TemplateNode[] = [{
      type: "element", tag: "table", attrs: [], events: [], children: [{
        type: "element", tag: "tbody", attrs: [], events: [], children: [{
          type: "element", tag: "tr", attrs: [], events: [], for: { source: "items.value", value: "r", blockId: "b0" },
          children: [{ type: "element", tag: "td", attrs: [], events: [], children: [{
            type: "element", tag: "Item", events: [], children: [],
            attrs: [{ kind: "dynamic", name: "key", value: "r" }, { kind: "dynamic", name: "label", value: "r" }],
          }] }],
        }],
      }],
    }];
    const page = defineComponent({
      id: "p1", name: "Page", file: "Page.vue", handlers: [], template,
      async script(ctx) { return { items: ctx.ref(["a", "b", "c"]) }; },
    });
    const { html, payload } = await renderAppAsync({
      page, components: { Item: item }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
    });
    const results = await runClientEngineProbe(`
      const child = createClientComponent({
        id: "m1", name: "Item", handlers: ["inc"],
        template: [{ type: "element", tag: "button", attrs: [{ kind: "static", name: "class", value: "bb" }], events: [{ name: "click", handler: "inc" }],
          children: [{ type: "interpolation", expression: "n.value", bindingId: "b0" }, { type: "text", value: ":" }, { type: "interpolation", expression: "label", bindingId: "b1" }] }],
        async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc, label: ctx.props.label }; }
      });
      globalThis.importComponent = async () => child;
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(payload))}"));
      document.body.innerHTML = decodeURIComponent("${encodeURIComponent(html)}");
      const template = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(template))}"));
      const node = template[0].children[0].children[0];
      const settle = () => new Promise((r) => setTimeout(r, 40));
      const unwrap = (h) => h.slice(h.indexOf("-->") + 3, h.lastIndexOf("<!--/rx-block-->"));
      const patch = async (items) => { applyPatches("s0", [{ type: "block", id: "b0", value: unwrap(renderNode(node, { items: { value: items } }, {}, "", "s0", "p1")) }]); await settle(); };
      const texts = () => Array.from(document.querySelectorAll("button.bb")).map((b) => b.textContent.trim()).join(",");
      const click = async (i) => { await handleDelegatedEvent("click", { target: document.querySelectorAll("button.bb")[i], preventDefault() {}, stopPropagation() {} }); await settle(); };
      t("server", texts() === "0:a,0:b,0:c", texts());
      await click(1);
      t("clicked", texts() === "0:a,1:b,0:c", texts());
      const before = document.querySelectorAll("button.bb")[1];
      await patch(["a", "b", "c"]);
      t("state preserved in the range", texts() === "0:a,1:b,0:c", texts());
      t("same DOM node reused", document.querySelectorAll("button.bb")[1] === before, "node replaced");
      await patch(["b", "c"]);
      t("kept after a delete", texts() === "1:b,0:c", texts());
      t("component markers are gone", !document.body.innerHTML.includes("rx-c:"), document.body.innerHTML);
    `);
    expectAllPass(results);
  });
});
