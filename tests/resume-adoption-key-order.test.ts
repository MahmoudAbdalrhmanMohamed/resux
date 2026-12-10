import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Regression coverage for the resume path: a server-rendered child inside a block is adopted by the client when
// the block re-renders, and the adoption decision compares props. The server writes its copy with the keys in a
// stable order (`stableChildJson`) and the client compares with the same stable form, so two prop objects that
// differ only in key order are the same props. If either side ever compares with plain `JSON.stringify`, that
// comparison stops being order-insensitive: the child is refused adoption, the server-rendered node is dropped,
// the placeholder stays behind and the component loses its state, for props that never changed.
//
// The store cannot see this path: /shop's filters are full page loads, so no block comparison ever fires there.

const itemTemplate: TemplateNode[] = [{
  type: "element", tag: "button", attrs: [{ kind: "static", name: "class", value: "bb" }],
  events: [{ name: "click", handler: "inc" }],
  children: [
    { type: "interpolation", expression: "n.value", bindingId: "b0" },
    { type: "text", value: ":" },
    { type: "interpolation", expression: "label", bindingId: "b1" },
    { type: "text", value: "/" },
    { type: "interpolation", expression: "size", bindingId: "b2" },
  ],
}];

function item() {
  return defineComponent({
    id: "m1", name: "Item", file: "Item.vue", handlers: ["inc"], template: itemTemplate,
    async script(ctx) {
      const n = ctx.ref(0);
      function inc() { n.value++; }
      const props = ctx.props as { label: string; size: string };
      return { n, inc, label: props.label, size: props.size };
    },
  });
}

const listTemplate: TemplateNode[] = [{
  type: "element", tag: "Item", events: [], children: [],
  for: { source: "items.value", value: "r", blockId: "b0" },
  attrs: [
    { kind: "dynamic", name: "label", value: "r" },
    { kind: "dynamic", name: "size", value: "'lg'" },
  ],
}];

async function serverRender() {
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], template: listTemplate,
    async script(ctx) { return { items: ctx.ref(["a", "b"]) }; },
  });
  return renderAppAsync({
    page, components: { Item: item() }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("resume: a server child whose props differ only in key order is adopted", () => {
  async function setup() {
    const { html, payload } = await serverRender();
    return `
      const child = createClientComponent({
        id: "m1", name: "Item", handlers: ["inc"],
        template: [{ type: "element", tag: "button", attrs: [{ kind: "static", name: "class", value: "bb" }],
          events: [{ name: "click", handler: "inc" }],
          children: [{ type: "interpolation", expression: "n.value", bindingId: "b0" }, { type: "text", value: ":" },
            { type: "interpolation", expression: "label", bindingId: "b1" }, { type: "text", value: "/" },
            { type: "interpolation", expression: "size", bindingId: "b2" }] }],
        async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc, label: ctx.props.label, size: ctx.props.size }; }
      });
      globalThis.importComponent = async () => child;
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(payload))}"));
      document.body.innerHTML = decodeURIComponent("${encodeURIComponent(`<div id="host">${html}</div>`)}");
      // The client's own render writes the same two props with the keys the other way round, which is what a
      // different attribute order in the block's template produces. Same props, different key order.
      const node = { type: "element", tag: "Item", events: [], children: [], for: { source: "items", value: "r", blockId: "b0" },
        attrs: [{ kind: "dynamic", name: "size", value: "'lg'" }, { kind: "dynamic", name: "label", value: "r" }] };
      const render = (items) => { const h = renderNode(node, { items }, {}, "", "s0", "p1"); return h.slice(h.indexOf(">") + 1, h.lastIndexOf("</span>")); };
      const settle = () => new Promise((r) => setTimeout(r, 40));
      const patch = async (items) => { applyPatches("s0", [{ type: "block", id: "b0", value: render(items) }]); await settle(); };
      const texts = () => Array.from(document.querySelectorAll("button.bb")).map((b) => b.textContent.trim()).join(",");
      const click = async (i) => { await handleDelegatedEvent("click", { target: document.querySelectorAll("button.bb")[i], preventDefault() {}, stopPropagation() {} }); await settle(); };
    `;
  }

  it("keeps the server-rendered node, its state, and leaves no placeholder", async () => {
    const results = await runClientEngineProbe(`${await setup()}
      t("server rendered both children", texts() === "0:a/lg,0:b/lg", texts());
      const before = document.querySelectorAll("button.bb")[1];
      await click(1);
      t("the server child took the click", texts() === "0:a/lg,1:b/lg", texts());
      await patch(["a", "b"]);
      t("props in another key order did not replace the node", document.querySelectorAll("button.bb")[1] === before, "node replaced");
      t("state survived the adoption", texts() === "0:a/lg,1:b/lg", texts());
      t("no placeholder left behind", !document.querySelector("[data-rx-child]"), document.body.innerHTML);
      t("the markers are gone", !document.body.innerHTML.includes("rx-c"), document.body.innerHTML);
    `);
    expectAllPass(results);
  });

  it("still patches when a prop really changed", async () => {
    const results = await runClientEngineProbe(`${await setup()}
      await patch(["a", "changed"]);
      t("the changed prop reached the DOM", texts() === "0:a/lg,0:changed/lg", texts());
      t("no placeholder left behind", !document.querySelector("[data-rx-child]"), document.body.innerHTML);
    `);
    expectAllPass(results);
  });
});
