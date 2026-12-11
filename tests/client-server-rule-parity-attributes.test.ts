import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Two more rules the client and the server each carry by hand: the name a prop takes when it lands on an element
// (aria-hidden, class, referrerpolicy), and how a class from a parent merges with the class an element already has.

async function serverHtml(nodes: TemplateNode[], script: () => Promise<Record<string, unknown>> = async () => ({})) {
  const page = defineComponent({
    id: "p1",
    name: "ParityPage",
    file: "ParityPage.vue",
    handlers: [],
    template: nodes,
    script,
  });
  const result = await renderApp({ page, components: {}, modules: { p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
  return result.html;
}

const propNames = ["ariaHidden", "ariaLabel", "dataTestId", "className", "referrerPolicy", "crossOrigin", "title"];

describe("client and server agree on the name a prop lands under", () => {
  it("maps a component prop name to the attribute name the server emits", async () => {
    const encoded = encodeURIComponent(JSON.stringify(propNames));
    const results = await runClientEngineProbe(`
      const names = JSON.parse(decodeURIComponent("${encoded}"));
      for (const name of names) t("client name for " + name, true, attributeNameForProp(name));
    `);
    // The client computes the name; the server's render has to carry that same name as an attribute, which is the
    // property that matters when a prop falls through to an element.
    for (const [index, name] of propNames.entries()) {
      const clientName = results[index]?.detail ?? "";
      const html = await serverHtml([
        {
          type: "element",
          tag: "ResuxImg",
          attrs: [
            { kind: "static", name: "src", value: "/i/h.jpg" },
            { kind: "static", name: "alt", value: "H" },
            { kind: "static", name, value: "v" },
          ],
          events: [],
          children: [],
        },
      ] as TemplateNode[]);
      expect(new RegExp(`\\s${clientName}=`).test(html), `${name} -> ${clientName} missing from ${html.slice(0, 160)}`).toBe(true);
    }
  });
});

describe("client and server agree on how a parent class merges", () => {
  it("merges a parent class onto the element's own class the same way", async () => {
    const child = defineComponent({
      id: "c1",
      name: "Card",
      file: "Card.vue",
      handlers: [],
      script: async () => ({}),
      template: [{ type: "element", tag: "div", attrs: [{ kind: "static", name: "class", value: "own" }], events: [], children: [{ type: "text", value: "x" }] }] as TemplateNode[],
    });
    const page = defineComponent({
      id: "p1",
      name: "ParityPage",
      file: "ParityPage.vue",
      handlers: [],
      script: async () => ({}),
      template: [{ type: "element", tag: "Card", attrs: [{ kind: "static", name: "class", value: "own other" }], events: [], children: [] }] as TemplateNode[],
    });
    const rendered = await renderApp({ page, components: { Card: child }, modules: { c1: "/c1.mjs", p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
    const serverClass = /<div class="([^"]*)"/.exec(rendered.html)?.[1] ?? "";

    const results = await runClientEngineProbe(`
      const host = document.createElement("div");
      host.innerHTML = '<div class="own" data-rx-fc-s0-b1="s0:b1"></div>';
      document.body.appendChild(host);
      const element = host.firstElementChild;
      patchFallthroughAttribute(element, "class", "data-rx-fc-s0-b1", "own other");
      t("client class", true, element.getAttribute("class"));
      patchFallthroughAttribute(element, "class", "data-rx-fc-s0-b1", "third");
      t("client class after the parent class changes", true, element.getAttribute("class"));
    `);
    // Both sides keep the element's own class and append the parent's, and neither drops a repeated token. That is
    // agreement today; the probe is what would notice if one side started deduplicating.
    expect(results[0]?.detail).toBe(serverClass);
    expect(results[1]?.detail).toBe("own third");
  });
});
