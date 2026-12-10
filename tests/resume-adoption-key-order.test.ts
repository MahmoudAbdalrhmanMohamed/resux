import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Regression coverage for the resume path: a server-rendered child inside a block is adopted by the client when
// the block re-renders, and the adoption decision compares props.
//
// Four call sites in `src/runtime/client-source/part-07.ts` decide that comparison, in two families:
//
//   server family
//     the props the server wrote are recorded with `stableChildJson(withoutKey(scope.props))`
//     an incoming child is adopted only when `stableChildJson(serializeProps(pending.props))` matches
//   client family
//     a child this runtime mounted records its props with plain `JSON.stringify(entry.props)`
//     a held child's props are compared with plain `JSON.stringify(pending.props)`
//
// The behavioural tests below cover the server family: a server child that fails the comparison is not adopted,
// the server-rendered node is dropped, and the state it held goes with it. The client family cannot be covered
// behaviourally here. `canUpdateClientChildProps` is true for a mounted child, so a props mismatch re-renders it in
// place rather than dropping it, and the DOM these tests read looks the same either way. Those two call sites are
// pinned statically in the last block instead.
//
// The server writes its props in template attribute order and the client compares against the same form, so two
// prop objects that differ only in key order are the same props. The fixture keeps both sides in an order that is
// not sorted, and different from each other: server `label`, `size`, `align`, client `size`, `label`, `align`. That
// matters for the proof: with a server order that happened to be sorted, a plain `JSON.stringify` on the server
// side would produce the same text as a stable one and that site would survive its own mutation.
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
    { type: "text", value: "/" },
    { type: "interpolation", expression: "align", bindingId: "b3" },
  ],
}];

function item() {
  return defineComponent({
    id: "m1", name: "Item", file: "Item.vue", handlers: ["inc"], template: itemTemplate,
    async script(ctx) {
      const n = ctx.ref(0);
      function inc() { n.value++; }
      const props = ctx.props as { label: string; size: string; align: string };
      return { n, inc, label: props.label, size: props.size, align: props.align };
    },
  });
}

const listTemplate: TemplateNode[] = [{
  type: "element", tag: "Item", events: [], children: [],
  for: { source: "items.value", value: "r", blockId: "b0" },
  attrs: [
    { kind: "dynamic", name: "label", value: "r" },
    { kind: "dynamic", name: "size", value: "'lg'" },
    { kind: "dynamic", name: "align", value: "'center'" },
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
        // The client template is the server one: a hand-written copy would drift from it silently.
        template: ${JSON.stringify(itemTemplate)},
        // This mirrors item()'s script, which cannot be shared because it carries a TypeScript cast.
        async script(ctx) { const n = ctx.ref(0); function inc() { n.value++; } return { n, inc, label: ctx.props.label, size: ctx.props.size, align: ctx.props.align }; }
      });
      globalThis.importComponent = async () => child;
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(payload))}"));
      document.body.innerHTML = decodeURIComponent("${encodeURIComponent(`<div id="host">${html}</div>`)}");
      // The client's own render writes the same three props in a different order, which is what a different
      // attribute order in the block's template produces. Same props, different key order.
      const node = { type: "element", tag: "Item", events: [], children: [], for: { source: "items", value: "r", blockId: "b0" },
        attrs: [{ kind: "dynamic", name: "size", value: "'lg'" }, { kind: "dynamic", name: "label", value: "r" }, { kind: "dynamic", name: "align", value: "'center'" }] };
      const render = (items) => { const h = renderNode(node, { items }, {}, "", "s0", "p1"); return h.slice(h.indexOf(">") + 1, h.lastIndexOf("</span>")); };
      // One macrotask turn, not a delay. The patch path queues microtasks that these assertions have to run after,
      // and a 0ms timer is FIFO behind them, so this cannot false-green on a slow machine. It is an ordering
      // dependency, not a window: swapping it for Promise.resolve() fails on a clean build, and under the 1370
      // mutation it fails on the markers and the state too.
      const settle = () => new Promise((r) => setTimeout(r, 0));
      const patch = async (items) => { applyPatches("s0", [{ type: "block", id: "b0", value: render(items) }]); await settle(); };
      const texts = () => Array.from(document.querySelectorAll("button.bb")).map((b) => b.textContent.trim()).join(",");
      const click = async (i) => { await handleDelegatedEvent("click", { target: document.querySelectorAll("button.bb")[i], preventDefault() {}, stopPropagation() {} }); await settle(); };
    `;
  }

  it("keeps the server-rendered node and its state", async () => {
    const results = await runClientEngineProbe(`${await setup()}
      t("server rendered both children", texts() === "0:a/lg/center,0:b/lg/center", texts());
      const before = document.querySelectorAll("button.bb")[1];
      await click(1);
      t("the server child took the click", texts() === "0:a/lg/center,1:b/lg/center", texts());
      await patch(["a", "b"]);
      t("props in another key order did not replace the node", document.querySelectorAll("button.bb")[1] === before, "node replaced");
      t("state survived the adoption", texts() === "0:a/lg/center,1:b/lg/center", texts());
      // Page sanity only: the block markers were consumed. This passes on a build where the node is replaced, so
      // it is not part of the adoption assertion.
      t("the markers are gone", !document.body.innerHTML.includes("rx-c"), document.body.innerHTML);
    `);
    expectAllPass(results);
  });

  it("still patches when a prop really changed", async () => {
    const results = await runClientEngineProbe(`${await setup()}
      await patch(["a", "changed"]);
      t("the changed prop reached the DOM", texts() === "0:a/lg/center,0:changed/lg/center", texts());
    `);
    expectAllPass(results);
  });
});

describe("the client family compares props with the same form on both sides", () => {
  // The browser runtime is assembled from these parts, so this is the copy that ships. The behavioural tests above
  // cannot see these two sites: a client-side props mismatch re-renders the child in place instead of dropping it,
  // so the observable they assert is unchanged whether the comparison is order-sensitive or not.
  it("records a mounted child's props and compares a held child's props with plain JSON.stringify", () => {
    // windows-latest checks the repository out with CRLF, and this is a text comparison.
    const source = readFileSync(
      new URL("../src/runtime/client-source/part-07.ts", import.meta.url),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(
      source.includes("propsJson: JSON.stringify(entry.props)"),
      "the mount site no longer records a mounted child's props with plain JSON.stringify. Plain stringify is this family's form on both sides, so a site that moves to stableChildJson has to move its pair, and this pin, with it.",
    ).toBe(true);
    expect(
      source.includes("const nextPropsJson = JSON.stringify(pending.props);"),
      "the held-child site no longer reads a held child's props with plain JSON.stringify. Plain stringify is this family's form on both sides, so a site that moves to stableChildJson has to move its pair, and this pin, with it.",
    ).toBe(true);
    // The refresh at part-07.ts:1488 passes a throwaway meta object to updateClientChildProps and never stores it.
    // If it were made to write the real meta, the stored value would become a stableChildJson string and the plain
    // compare above would be comparing across families, which is the defect this file exists to catch.
    expect(
      source.includes("updateClientChildProps({ id: childId, meta: { component, tag: patch.tag, propsJson: stableChildJson(record.props) } }"),
      "the 1488 refresh no longer targets a throwaway meta object: it would store a stable form where the plain compare reads",
    ).toBe(true);
    // The refresh's own guard, one line above the call it feeds: it compares the stored props with the stable form
    // of the incoming ones, so a child whose props arrive in another key order is left alone. This is the site the
    // behavioural tests cannot reach. A stable-versus-plain mismatch here does not drop a node or lose state, it
    // makes every refresh re-render the child with the values it already had, and the DOM, the node identity and
    // the scope state are identical either way. Seeing it would need a template expression with a side effect,
    // which is not something the framework promises, so it is pinned here instead.
    expect(
      source.includes("if (stableChildJson(record.props) === nextJson) return;"),
      "the refresh guard no longer compares the stored props with the stable form of the incoming ones",
    ).toBe(true);
  });
});
