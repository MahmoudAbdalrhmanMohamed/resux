import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, renderClientPatches, type TemplateNode } from "resuxjs/runtime";
import { runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The server render and the client patch have to agree on what a false value means, or the same page shows one thing
// in the HTML and another after the first update: `:data-open="open"` rendered with no data-open and then gained
// data-open="false" at hydration, which turns on any [data-open] rule on a closed element.

const attrs = [
  { kind: "dynamic", name: "data-open", value: "open.value", bindingId: "b1" },
  { kind: "dynamic", name: "title", value: "title.value", bindingId: "b2" },
  { kind: "dynamic", name: "aria-expanded", value: "expanded.value", bindingId: "b3" },
  { kind: "dynamic", name: "disabled", value: "disabled.value", bindingId: "b4" },
  { kind: "dynamic", name: "alt", value: "alt.value", bindingId: "b5" },
  { kind: "dynamic", name: "download", value: "download.value", bindingId: "b6" },
  { kind: "dynamic", name: "href", value: "href.value", bindingId: "b7" },
  { kind: "dynamic", name: "aria-label", value: "label.value", bindingId: "b8" },
] as unknown as TemplateNode["attrs"];

const names = [
  "data-open", "title", "aria-expanded", "disabled", "alt", "download", "href", "aria-label",
];

async function renderServer(values: Record<string, unknown>) {
  const page = defineComponent({
    id: "p1",
    name: "Page",
    file: "Page.vue",
    handlers: [],
    async script(ctx) {
      return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, ctx.ref(value)]));
    },
    template: [{
      type: "element",
      tag: "a",
      attrs,
      events: [],
      children: [{ type: "text", value: "x" }],
    }],
  });
  return renderAppAsync({
    page,
    components: {},
    modules: { p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

async function patched(html: string, patches: Array<{ id: string; attr: string; value: unknown }>) {
  const enc = encodeURIComponent;
  return runClientEngineProbe(`
    document.body.innerHTML = decodeURIComponent("${enc('<div id="host">' + html + "</div>")}");
    const el = () => document.querySelector("a");
    applyPatches("s0", ${JSON.stringify(patches.map((patch) => ({ type: "attr", id: patch.id, attr: patch.attr, value: patch.value })))});
    t("markup", true, el().outerHTML);`);
}

const outerHtml = (out: Array<{ name: string; pass: boolean; detail: string }>) =>
  out.find((entry) => entry.name === "markup")?.detail ?? "";

const state = (markup: string, name: string) => {
  const match = new RegExp(`\\s${name}(?:="([^"]*)")?(?=[\\s>])`).exec(markup);
  return match ? (match[1] === undefined ? "" : match[1]) : null;
};

const patchList = (values: Record<string, unknown>) =>
  [
    { id: "b1", attr: "data-open", value: values.open },
    { id: "b2", attr: "title", value: values.title },
    { id: "b3", attr: "aria-expanded", value: values.expanded },
    { id: "b4", attr: "disabled", value: values.disabled },
    { id: "b5", attr: "alt", value: values.alt },
    { id: "b6", attr: "download", value: values.download },
    { id: "b7", attr: "href", value: values.href },
    { id: "b8", attr: "aria-label", value: values.label },
  ];

async function bothSides(values: Record<string, unknown>) {
  const server = (await renderServer(values)).html;
  const client = outerHtml(await patched(server, patchList(values)));
  return { server, client };
}

describe("the server render and the client patch agree on a false value", () => {
  it("writes the string for data, title and aria, and omits only a real boolean attribute", async () => {
    const { server, client } = await bothSides({
      open: false, title: false, expanded: false, disabled: false, alt: "", download: false, href: "", label: false,
    });
    for (const name of names) {
      expect(`${name}:${state(client, name)}`).toBe(`${name}:${state(server, name)}`);
    }
    // And the agreed state is the one the page meant: strings for values, absent for presence-based attributes.
    expect(state(server, "data-open")).toBe("false");
    expect(state(server, "title")).toBe("false");
    expect(state(server, "aria-expanded")).toBe("false");
    expect(state(server, "disabled")).toBeNull();
    expect(state(server, "download")).toBeNull();
    // An empty string is a value, not an absence: :alt="''" writes alt="".
    expect(state(server, "alt")).toBe("");
    expect(state(server, "href")).toBe("");
  }, 60000);

  it("agrees on a true value too", async () => {
    const { server, client } = await bothSides({
      open: true, title: "t", expanded: true, disabled: true, alt: "pic", download: true, href: "/x", label: "l",
    });
    for (const name of names) {
      expect(`${name}:${state(client, name)}`).toBe(`${name}:${state(server, name)}`);
    }
    expect(state(server, "data-open")).toBe("true");
    expect(state(server, "aria-expanded")).toBe("true");
    // A true boolean attribute is String(true) on both sides: the DOM treats presence as the value either way.
    expect(state(server, "disabled")).toBe("true");
    expect(state(server, "download")).toBe("true");
  }, 60000);

  it("leaves a nullish value off both sides instead of writing an empty attribute", async () => {
    const { server, client } = await bothSides({
      open: null, title: null, expanded: null, disabled: null, alt: null, download: null, href: null, label: null,
    });
    for (const name of names) {
      expect(`${name}:${state(client, name)}`).toBe(`${name}:${state(server, name)}`);
      // href="" reloads the page, alt="" declares an image decorative, aria-label="" overrides the element's own text.
      expect(`${name}:${state(server, name)}`).toBe(`${name}:null`);
    }
  }, 60000);

  it("emits a null patch for a nullish binding, so the client removes instead of writing an empty attribute", () => {
    const template = [{
      type: "element",
      tag: "a",
      attrs: [
        { kind: "dynamic", name: "href", value: "href.value", bindingId: "b7" },
        { kind: "dynamic", name: "alt", value: "alt.value", bindingId: "b5" },
        { kind: "dynamic", name: "aria-label", value: "label.value", bindingId: "b8" },
      ],
      events: [],
      children: [],
    }] as unknown as TemplateNode[];
    const nullish = renderClientPatches(template, { href: { value: null }, alt: { value: undefined }, label: { value: null } }, "s0");
    expect(nullish.map((patch) => (patch as { value: unknown }).value)).toEqual([null, null, null]);
    // An empty string is still a value: :alt="''" has to write alt="".
    const empty = renderClientPatches(template, { href: { value: "" }, alt: { value: "" }, label: { value: "" } }, "s0");
    expect(empty.map((patch) => (patch as { value: unknown }).value)).toEqual(["", "", ""]);
  }, 60000);

  it("treats false the same way when the client renders new markup", async () => {
    const out = await runClientEngineProbe(`
      const node = { type: "element", tag: "a", events: [], children: [], attrs: [
        { kind: "dynamic", name: "data-open", value: "open", bindingId: "b1" },
        { kind: "dynamic", name: "disabled", value: "disabled", bindingId: "b4" },
        { kind: "dynamic", name: "href", value: "href", bindingId: "b7" },
        { kind: "dynamic", name: "alt", value: "alt", bindingId: "b5" },
      ] };
      t("markup", true, renderElement(node, {}, { open: false, disabled: false, href: null, alt: "" }, "s", "s0", "m"));`);
    const markup = outerHtml(out);
    expect(markup).toContain('data-open="false"');
    expect(markup).not.toContain("disabled=");
    expect(markup).not.toContain("href=");
    expect(markup).toContain('alt=""');
  }, 60000);
});
