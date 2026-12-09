import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A boolean attribute's name is its state, so the strings that spell that state have to mean it too. The case that
// surfaced this: :disabled="cond ? 'true' : 'false'" rendered disabled="false" on the server, which is a disabled
// control, and the client removed the attribute at hydration, which enabled it. Both sides now read the string.

const attr = (html: string, name: string) => {
  const match = new RegExp(`\\s${name}(?:="([^"]*)")?(?=[\\s>/])`).exec(html);
  return match ? (match[1] === undefined ? "" : match[1]) : null;
};

async function renderPage(
  template: TemplateNode[],
  values: Record<string, unknown>,
  components: Record<string, unknown> = {},
) {
  const page = defineComponent({
    id: "p1",
    name: "Page",
    file: "Page.vue",
    handlers: [],
    async script(ctx) {
      return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, ctx.ref(value)]));
    },
    template,
  });
  return renderAppAsync({
    page,
    components,
    modules: { p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("a boolean attribute reads the strings that spell its state", () => {
  it("server: 'false' omits, and 'true', '' and the bare name keep the attribute", async () => {
    const { html } = await renderPage(
      [{
        type: "element",
        tag: "button",
        events: [],
        children: [{ type: "text", value: "x" }],
        attrs: [
          { kind: "dynamic", name: "disabled", value: "off.value", bindingId: "b1" },
          { kind: "dynamic", name: "readonly", value: "on.value", bindingId: "b2" },
          { kind: "dynamic", name: "required", value: "blank.value", bindingId: "b3" },
          { kind: "dynamic", name: "hidden", value: "bare.value", bindingId: "b4" },
        ],
      }] as unknown as TemplateNode[],
      { off: "false", on: "true", blank: "", bare: "hidden" },
    );
    expect(attr(html, "disabled")).toBeNull();
    expect(attr(html, "readonly")).toBe("true");
    expect(attr(html, "required")).toBe("");
    expect(attr(html, "hidden")).toBe("hidden");
  }, 60000);

  it("server: a non-boolean name keeps 'false', and an empty string stays a value", async () => {
    const { html } = await renderPage(
      [{
        type: "element",
        tag: "a",
        events: [],
        children: [{ type: "text", value: "x" }],
        attrs: [
          { kind: "dynamic", name: "aria-hidden", value: "ah.value", bindingId: "b1" },
          { kind: "dynamic", name: "aria-expanded", value: "ae.value", bindingId: "b2" },
          { kind: "dynamic", name: "data-open", value: "dopen.value", bindingId: "b3" },
          { kind: "dynamic", name: "alt", value: "alt.value", bindingId: "b4" },
        ],
      }] as unknown as TemplateNode[],
      { ah: false, ae: "false", dopen: "false", alt: "" },
    );
    expect(attr(html, "aria-hidden")).toBe("false");
    expect(attr(html, "aria-expanded")).toBe("false");
    expect(attr(html, "data-open")).toBe("false");
    expect(attr(html, "alt")).toBe("");
  }, 60000);

  it("server: a fallthrough attribute on a component tag follows the same rule", async () => {
    const child = defineComponent({
      id: "m1",
      name: "Child",
      file: "Child.vue",
      handlers: [],
      declaredProps: [],
      inheritAttrs: true,
      async script() { return {}; },
      template: [{ type: "element", tag: "div", attrs: [{ kind: "static", name: "class", value: "c" }], events: [], children: [{ type: "text", value: "x" }] }] as never,
    });
    const { html } = await renderPage(
      [{
        type: "element",
        tag: "Child",
        events: [],
        children: [],
        attrs: [
          { kind: "dynamic", name: "aria-hidden", value: "ah.value", bindingId: "b1" },
          { kind: "dynamic", name: "hidden", value: "hid.value", bindingId: "b2" },
          { kind: "dynamic", name: "data-open", value: "dopen.value", bindingId: "b3" },
        ],
      }] as unknown as TemplateNode[],
      { ah: false, hid: false, dopen: false },
      { Child: child },
    );
    expect(attr(html, "aria-hidden")).toBe("false");
    expect(attr(html, "data-open")).toBe("false");
    expect(attr(html, "hidden")).toBeNull();
  }, 60000);

  it("server: an image passthrough attribute follows the same rule", async () => {
    const { html } = await renderPage(
      [{
        type: "element",
        tag: "ResuxImg",
        events: [],
        children: [],
        attrs: [
          { kind: "static", name: "src", value: "/img/source.png" },
          { kind: "static", name: "alt", value: "a" },
          { kind: "static", name: "width", value: "400" },
          { kind: "dynamic", name: "aria-hidden", value: "ah.value", bindingId: "b1" },
          { kind: "dynamic", name: "hidden", value: "hid.value", bindingId: "b2" },
        ],
      }] as unknown as TemplateNode[],
      { ah: false, hid: false },
    );
    expect(attr(html, "aria-hidden")).toBe("false");
    expect(attr(html, "hidden")).toBeNull();
  }, 60000);

  it("client: a fallthrough patch records 'false' for aria and an absence for a boolean name", async () => {
    const out = await runClientEngineProbe(`
      document.body.innerHTML = '<div id="root"></div>';
      const el = document.getElementById("root");
      patchFallthroughAttribute(el, "aria-hidden", "data-rx-fa-s0-b1", false);
      patchFallthroughAttribute(el, "hidden", "data-rx-fa-s0-b2", "false");
      patchFallthroughAttribute(el, "data-open", "data-rx-fa-s0-b3", "false");
      t("markup", true, el.outerHTML);`);
    const markup = out.find((entry) => entry.name === "markup")?.detail ?? "";
    expect(attr(markup, "data-rx-fa-s0-b1")).toBe("false");
    expect(attr(markup, "data-rx-fa-s0-b2")).toBe("");
    expect(attr(markup, "data-rx-fa-s0-b3")).toBe("false");
  }, 60000);

  it("client: the patch producers carry null for nullish and an empty string for ''", async () => {
    const out = await runClientEngineProbe(`
      const node = { type: "element", tag: "a", events: [], children: [], attrs: [
        { kind: "dynamic", name: "href", value: "href.value", bindingId: "b1" },
        { kind: "dynamic", name: "alt", value: "alt.value", bindingId: "b2" },
        { kind: "dynamic", name: "ref", value: "refv.value", bindingId: "b3" },
      ] };
      const patches = [];
      collectPatches([node], {}, { href: { value: null }, alt: { value: "" }, refv: { value: null } }, patches, undefined, "s0", "m0");
      t("values", true, JSON.stringify(patches.map((patch) => patch.value)));`);
    const values = out.find((entry) => entry.name === "values")?.detail ?? "";
    expect(values).toBe('[null,"",null,null]');
  }, 60000);

  it("server and client read 'FALSE', ' false ' and 'False' as the same false", async () => {
    const { html } = await renderPage(
      [{
        type: "element",
        tag: "button",
        events: [],
        children: [{ type: "text", value: "x" }],
        attrs: [
          { kind: "dynamic", name: "disabled", value: "a.value", bindingId: "b1" },
          { kind: "dynamic", name: "readonly", value: "b.value", bindingId: "b2" },
          { kind: "dynamic", name: "required", value: "c.value", bindingId: "b3" },
        ],
      }] as unknown as TemplateNode[],
      { a: "FALSE", b: " false ", c: "False" },
    );
    expect(attr(html, "disabled")).toBeNull();
    expect(attr(html, "readonly")).toBeNull();
    expect(attr(html, "required")).toBeNull();

    const out = await runClientEngineProbe(`
      const node = { type: "element", tag: "button", events: [], children: [], attrs: [
        { kind: "dynamic", name: "disabled", value: "a.value", bindingId: "b1" },
        { kind: "dynamic", name: "required", value: "c.value", bindingId: "b3" },
      ] };
      const patches = [];
      collectPatches([node], {}, { a: { value: "FALSE" }, c: { value: "False" } }, patches, undefined, "s0", "m0");
      t("values", true, JSON.stringify(patches.map((patch) => patch.value)));`);
    const values = out.find((entry) => entry.name === "values")?.detail ?? "";
    expect(values).toBe("[null,null]");
  }, 60000);

  it("client: the image passthrough drops a false boolean string and keeps a false aria", async () => {
    const out = await runClientEngineProbe(`
      t("attrs", true, JSON.stringify(collectClientImageAttrs({ ariaHidden: false, hidden: "false", dataOpen: false, srcset: "" })));`);
    const attrs = out.find((entry) => entry.name === "attrs")?.detail ?? "";
    expect(attrs).toBe('{"aria-hidden":"false","data-open":"false","srcset":""}');
  }, 60000);
});
