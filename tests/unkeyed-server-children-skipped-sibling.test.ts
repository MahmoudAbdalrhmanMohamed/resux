import { describe, it } from "vitest";

// Edge cases for keyed server-rendered children inside v-for / v-if blocks (see keyed-server-children-in-blocks.test.ts):
// duplicate keys, key type changes, empty then refilled lists, slot content, nested blocks and component boundaries.
// Each one must keep working without errors; children that cannot be adopted are created again, as before.
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

const btn = (extra: TemplateNode[] = []): TemplateNode[] => [{
  type: "element", tag: "button", attrs: [{ kind: "static", name: "class", value: "bb" }],
  events: [{ name: "click", handler: "inc" }],
  children: [{ type: "interpolation", expression: "n.value", bindingId: "b0" }, { type: "text", value: ":" }, { type: "interpolation", expression: "label", bindingId: "b1" }, ...extra],
}];
const item = () => defineComponent({ id: "m1", name: "Item", file: "Item.vue", handlers: ["inc"], template: btn(),
  async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc, label: String((ctx.props as any).label) }; } });
const slotItem = () => defineComponent({ id: "m1", name: "Item", file: "Item.vue", handlers: ["inc"], template: btn([{ type: "element", tag: "slot", attrs: [], events: [], children: [] } as any]),
  async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc, label: String((ctx.props as any).label) }; } });
const itemNode = (extraAttrs: any[] = [], children: any[] = [], extra: any = {}) => ({
  type: "element", tag: "Item", events: [], children,
  attrs: [{ kind: "dynamic", name: "key", value: "r" }, { kind: "dynamic", name: "label", value: "r" }, ...extraAttrs], ...extra });
const forOf = (src = "items.value", blockId = "b0") => ({ source: src, value: "r", blockId });

const CLIENT_ITEM = `createClientComponent({ id: "m1", name: "Item", handlers: ["inc"],
  template: [{ type: "element", tag: "button", attrs: [{ kind: "static", name: "class", value: "bb" }], events: [{ name: "click", handler: "inc" }],
    children: [{ type: "interpolation", expression: "n.value", bindingId: "b0" }, { type: "text", value: ":" }, { type: "interpolation", expression: "label", bindingId: "b1" }] }],
  async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc, label: String(ctx.props.label) }; } })`;

async function server(pageTemplate: TemplateNode[], components: any, init: unknown) {
  const page = defineComponent({ id: "p1", name: "Page", file: "Page.vue", handlers: [], template: pageTemplate,
    async script(ctx) { return { items: ctx.ref(init), show: ctx.ref(true) }; } });
  return renderAppAsync({ page, components, modules: { m1: "/m1.mjs", m2: "/m2.mjs", p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
}
const enc = (s: string) => encodeURIComponent(s);
function prelude(r: any, node: string, clientComps = `{ m1: ${CLIENT_ITEM} }`) {
  return `
    const comps = ${clientComps};
    globalThis.importComponent = async (id) => comps[id];
    globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(r.payload))}"));
    document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + r.html + '</div>')}");
    const node = ${node};
    const settle = () => new Promise((r) => setTimeout(r, 40));
    const texts = () => Array.from(document.querySelectorAll("button.bb")).map((b) => b.textContent.trim()).join(",");
    const click = async (i) => { await handleDelegatedEvent("click", { target: document.querySelectorAll("button.bb")[i], preventDefault() {}, stopPropagation() {} }); await settle(); };
    const blockHtml = (n, scope, locals, sid, mod) => { const h = renderNode(n, scope, locals || {}, "", sid || "s0", mod || "p1"); return h.slice(h.indexOf(">") + 1, h.lastIndexOf("</span>")); };
    const patch = async (items, extra) => { applyPatches("s0", [{ type: "block", id: "b0", value: blockHtml(extra || node, { items: { value: items }, show: { value: true } }) }]); await settle(); };
  `;
}
const nodeStr = (n: unknown) => JSON.stringify(n);

describe("unkeyed adoption keeps positions when a sibling is not adopted", () => {
  const tpl = () => ({
    type: "element", tag: "div", attrs: [], events: [], for: forOf(),
    children: [
      { type: "element", tag: "Item", events: [], attrs: [{ kind: "static", name: "label", value: "s" }], children: [], slots: { default: { children: [{ type: "text", value: "S" }] } }, slotsId: "x0" },
      { type: "element", tag: "Item", events: [], attrs: [{ kind: "static", name: "label", value: "p" }], children: [] },
    ],
  }) as any;

  it("a plain sibling after a slotted one keeps its state on the first re-render", async () => {
    const r = await server([tpl()], { Item: slotItem() }, ["a"]);
    expectAllPass(await runClientEngineProbe(`${prelude(r, nodeStr(tpl()))}
      await click(1);
      const plain = () => document.querySelectorAll("button.bb")[1].textContent.trim();
      t("clicked the plain child", plain() === "1:p", texts());
      await patch(["a"]);
      t("plain child keeps its state", plain() === "1:p", texts());
    `));
  });
});
