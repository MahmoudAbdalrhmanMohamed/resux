import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A child whose root element has v-if still receives the parent's attributes (and native listeners), also after the
// browser hides and shows the root again. The root is a block-level element, so the block is wrapped in a comment
// range rather than a span (a span may not contain it): the attributes go on the root, and the payload that puts
// them back after a hide travels in a comment in front of the block, outside the range the patch replaces.

const vifRoot: TemplateNode[] = [{
  type: "element", tag: "div", events: [], children: [{ type: "text", value: "x" }],
  if: { expression: "show", blockId: "b0" }, attrs: [{ kind: "static", name: "class", value: "c" }],
}];
const parentAttrs = [{ kind: "static" as const, name: "class", value: "p" }, { kind: "static" as const, name: "aria-label", value: "a" }];

async function render(show: boolean) {
  const child = defineComponent({
    id: "m1", name: "Child", file: "Child.vue", handlers: [], template: vifRoot, declaredProps: [], inheritAttrs: true,
    async script() { return { show }; },
  });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], async script() { return {}; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Child", attrs: parentAttrs, events: [], children: [] }] }],
  });
  return renderAppAsync({
    page, components: { Child: child }, modules: { m1: "/m1.mjs", p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

function parse(html: string) {
  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `<main>${html}</main>`;
  return window;
}

describe("v-if root fallthrough", () => {
  it("server: puts the attributes on the shown root, and carries them in front of the block", async () => {
    const { html } = await render(true);
    const window = parse(html);
    try {
      const root = window.document.querySelector("main > div");
      expect(root).not.toBeNull();
      expect(root?.getAttribute("class")).toBe("c p");
      expect(root?.getAttribute("aria-label")).toBe("a");
      expect(root?.textContent).toBe("x");
      // Nothing was invented between the block and its content: the root is the block's only child.
      expect(window.document.querySelector("main > span")).toBeNull();
      expect(html).toContain("rx-fall:");
    } finally {
      await window.happyDOM.close();
    }
  });

  it("server: a hidden root renders nothing but the fallthrough payload is still carried", async () => {
    const { html } = await render(false);
    const window = parse(html);
    try {
      expect(window.document.querySelector("main > div")).toBeNull();
      expect(html).toContain("rx-fall:");
    } finally {
      await window.happyDOM.close();
    }
  });

  it("client: showing the root again after hiding puts the attributes back on the element", async () => {
    const hidden = await render(false);
    const enc = encodeURIComponent;
    expectAllPass(await runClientEngineProbe(`
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(hidden.payload))}"));
      document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + hidden.html + "</div>")}");
      const walker = document.createTreeWalker(document.getElementById("host"), 128);
      let blockKey = "";
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (String(node.data).startsWith("rx-block:")) { blockKey = String(node.data).slice("rx-block:".length); break; }
      }
      const scopeId = blockKey.split(":")[0];
      const blockId = blockKey.split(":")[1];
      applyPatches(scopeId, [{ type: "block", id: blockId, value: '<div class="c">x</div>' }]);
      const div = document.querySelector("div.c");
      t("root shown", !!div, document.body.innerHTML);
      t("class merged", div && div.getAttribute("class") === "c p", div && div.outerHTML);
      t("aria-label set", div && div.getAttribute("aria-label") === "a", div && div.outerHTML);
      applyPatches(scopeId, [{ type: "block", id: blockId, value: "" }]);
      t("root hidden", !document.querySelector("div.c"), document.body.innerHTML);
      applyPatches(scopeId, [{ type: "block", id: blockId, value: '<div class="c">y</div>' }]);
      const again = document.querySelector("div.c");
      t("still merged after hide and show", again && again.getAttribute("class") === "c p" && again.getAttribute("aria-label") === "a", again && again.outerHTML);
    `));
  });
});

// The whole line, composed: a block that the browser parses with content in it, then hides, then shows again with
// a child that has new props. Every step asks the same two questions: are the parent's attributes on the root
// element, and does the child show the value it was given. A wrapper that changes shape between the steps, or a
// wrapper the parser moves the content out of, fails one of them.
const innerChild = () => defineComponent({
  id: "m2", name: "Inner", file: "Inner.vue", handlers: [], declaredProps: ["label"],
  template: [{
    type: "element", tag: "p", events: [],
    attrs: [{ kind: "dynamic", name: "data-label", value: "props.label", bindingId: "b0" }],
    children: [{ type: "interpolation", expression: "props.label", bindingId: "b1" }],
  }],
  async script(ctx) { const props = ctx.defineProps<{ label: string }>(); return { props }; },
});

async function renderWrap(show: boolean, label: string, pageAttrs: { kind: "static"; name: string; value: string }[] = parentAttrs) {
  const wrap = defineComponent({
    id: "m1", name: "Wrap", file: "Wrap.vue", handlers: [], declaredProps: [],
    template: [{
      type: "element", tag: "div", events: [], attrs: [{ kind: "static", name: "class", value: "c" }],
      if: { expression: "show", blockId: "b0" },
      children: [{ type: "element", tag: "Inner", events: [], children: [], attrs: [{ kind: "dynamic", name: "label", value: "label", bindingId: "b2" }] }],
    }],
    async script() { return { show, label }; },
  });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], async script() { return {}; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Wrap", attrs: pageAttrs, events: [], children: [] }] }],
  });
  return renderAppAsync({
    page, components: { Wrap: wrap, Inner: innerChild() }, modules: { m1: "/m1.mjs", m2: "/m2.mjs", p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("a block that hides, shows again, and gives its child new props", () => {
  it("keeps the attributes on the root and the child's value current at every step", async () => {
    const first = await renderWrap(true, "first");
    // The value a block patch carries is the client render of the block, which does not contain the parent's
    // attributes: those live on the wrapper and are put back by the patch. So the page renders this one without
    // them, and the attributes in the assertion can only have come from the fallthrough payload.
    const third = await renderWrap(true, "third", []);
    const enc = encodeURIComponent;
    expectAllPass(await runClientEngineProbe(`
      globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${enc(JSON.stringify(first.payload))}"));
      document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + first.html + "</div>")}");
      const host = document.getElementById("host");
      const marker = host.innerHTML.match(/rx-block:([^>]*?)-->/);
      const scopeId = marker[1].split(":")[0];
      const blockId = marker[1].split(":")[1];
      const blockValue = (html) => { const start = html.indexOf("<!--rx-block:"); const from = html.indexOf("-->", start) + 3; return html.slice(from, html.lastIndexOf("<!--/rx-block-->")); };
      const settle = () => new Promise((r) => setTimeout(r, 30));
      const root = () => host.querySelector("div.c");
      const text = () => { const el = host.querySelector("[data-label]"); return el ? el.textContent.trim() : null; };
      t("parsed: one root, inside the block", host.querySelectorAll("div.c").length === 1, host.innerHTML);
      t("parsed: attributes on the root", root().getAttribute("class") === "c p" && root().getAttribute("aria-label") === "a", root().outerHTML);
      t("parsed: child shows the first value", text() === "first", String(text()));
      applyPatches(scopeId, [{ type: "block", id: blockId, value: "" }]);
      await settle();
      t("hidden: the root is gone", !root(), host.innerHTML);
      t("hidden: the child is gone with it", text() === null, String(text()));
      applyPatches(scopeId, [{ type: "block", id: blockId, value: blockValue(decodeURIComponent("${enc(third.html)}")) }]);
      await settle();
      t("shown again: one root, inside the block", host.querySelectorAll("div.c").length === 1, host.innerHTML);
      t("shown again: attributes on the root", root().getAttribute("class") === "c p" && root().getAttribute("aria-label") === "a", root().outerHTML);
      t("shown again: child took the new props", text() === "third", String(text()));
    `));
  });
});
