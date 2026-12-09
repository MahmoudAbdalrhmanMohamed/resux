import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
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
] as unknown as TemplateNode["attrs"];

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

describe("the server render and the client patch agree on a false value", () => {
  it("writes the string for data, title and aria, and omits only a real boolean attribute", async () => {
    const values = { open: false, title: false, expanded: false, disabled: false, alt: "", download: false };
    const server = (await renderServer(values)).html;
    const client = outerHtml(await patched(server, [
      { id: "b1", attr: "data-open", value: false },
      { id: "b2", attr: "title", value: false },
      { id: "b3", attr: "aria-expanded", value: false },
      { id: "b4", attr: "disabled", value: false },
      { id: "b5", attr: "alt", value: "" },
      { id: "b6", attr: "download", value: false },
    ]));
    for (const name of ["data-open", "title", "aria-expanded", "disabled", "alt", "download"]) {
      expect(`${name}:${state(client, name)}`).toBe(`${name}:${state(server, name)}`);
    }
    // And the agreed state is the one the page meant: strings for values, absent for presence-based attributes.
    expect(state(server, "data-open")).toBe("false");
    expect(state(server, "title")).toBe("false");
    expect(state(server, "aria-expanded")).toBe("false");
    expect(state(server, "disabled")).toBeNull();
    expect(state(server, "download")).toBeNull();
    expect(state(server, "alt")).toBe("");
  }, 60000);

  it("agrees on a true value too", async () => {
    const values = { open: true, title: "t", expanded: true, disabled: true, alt: "pic", download: true };
    const server = (await renderServer(values)).html;
    const client = outerHtml(await patched(server, [
      { id: "b1", attr: "data-open", value: true },
      { id: "b2", attr: "title", value: "t" },
      { id: "b3", attr: "aria-expanded", value: true },
      { id: "b4", attr: "disabled", value: true },
      { id: "b5", attr: "alt", value: "pic" },
      { id: "b6", attr: "download", value: true },
    ]));
    for (const name of ["data-open", "title", "aria-expanded", "disabled", "alt", "download"]) {
      expect(`${name}:${state(client, name)}`).toBe(`${name}:${state(server, name)}`);
    }
    expect(state(server, "data-open")).toBe("true");
    expect(state(server, "aria-expanded")).toBe("true");
    // A true boolean attribute is String(true) on both sides: the DOM treats presence as the value either way.
    expect(state(server, "disabled")).toBe("true");
    expect(state(server, "download")).toBe("true");
  }, 60000);
});
