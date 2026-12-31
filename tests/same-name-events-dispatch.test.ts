import { describe, expect, it } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A control with v-model and its own handler for the same event used to compile to two events with one name, which the
// server wrote as two attributes of the same name. An HTML parser keeps the first and discards the rest, so the model
// handler ran and the author's did not - on every form control, with nothing reported anywhere. Handlers for one event
// name now travel as entries in one attribute and the dispatcher runs each one with its own modifiers and its own
// error boundary.

const MARKUP = (eventAttr: string, modAttr: string) =>
  `<span data-rx-page><select id="city" ${eventAttr}${modAttr}><option value="a">A</option><option value="b">B</option></select></span>`;

const SETUP = (markup: string) => `
  globalThis.__calls = [];
  const page = createClientComponent({
    id: "m1", name: "Page", handlers: ["first", "second", "boom"],
    template: [{ type: "element", tag: "span", attrs: [{ kind: "static", name: "id", value: "n" }], events: [],
      children: [{ type: "interpolation", expression: "probe.value", bindingId: "b0" }] }],
    async script(ctx) {
      const probe = ctx.useGlobalState("probe", () => 0);
      function first(event, locals) { globalThis.__calls.push("first"); if (globalThis.__seen) globalThis.__seen.push(locals && locals.q); }
      function second(event, locals) { globalThis.__calls.push("second"); if (globalThis.__seen) globalThis.__seen.push(locals && locals.q); }
      function boom(event) { globalThis.__calls.push("boom"); throw new Error("handler boom"); }
      return { probe, first, second, boom };
    }
  });
  globalThis.importComponent = async () => page;
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: { s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: ["probe"], asyncData: {} } },
    modules: { m1: "/m1.mjs" },
    globalState: { probe: 0 }
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fire = () => document.querySelector("#city").dispatchEvent(new Event("change", { bubbles: true }));
`;

describe("client runtime: several handlers bound to one event name", () => {
  it("runs every entry, in the order the attribute lists them", async () => {
    const results = await runClientEngineProbe(`${SETUP("")}
      globalThis.__RESUX_RESUME_PAGE_SCOPES__();
      await sleep(60);
      fire();
      await sleep(120);
      t("both handlers ran, in order", JSON.stringify(globalThis.__calls) === JSON.stringify(["first", "second"]), JSON.stringify(globalThis.__calls));
    `, { documentHtml: MARKUP('data-rx-on-change="s1:m1:first s1:m1:second"', "") });
    expectAllPass(results);
  });

  it("applies .once to the entry that carries it and not to the other", async () => {
    const results = await runClientEngineProbe(`${SETUP("")}
      globalThis.__RESUX_RESUME_PAGE_SCOPES__();
      await sleep(60);
      fire();
      await sleep(120);
      fire();
      await sleep(120);
      const calls = globalThis.__calls;
      t("first ran twice, second once", JSON.stringify(calls) === JSON.stringify(["first", "second", "first"]), JSON.stringify(calls));
    `, { documentHtml: MARKUP('data-rx-on-change="s1:m1:first s1:m1:second"', ' data-rx-mod-change="once" data-rx-mod-change-each="|once"') });
    expectAllPass(results);
  });

  it("keeps running the next entry when one throws", async () => {
    const results = await runClientEngineProbe(`${SETUP("")}
      globalThis.__RESUX_RESUME_PAGE_SCOPES__();
      await sleep(60);
      fire();
      await sleep(150);
      t("the handler after the throwing one still ran", globalThis.__calls.indexOf("second") !== -1, JSON.stringify(globalThis.__calls));
    `, { documentHtml: MARKUP('data-rx-on-change="s1:m1:boom s1:m1:second"', "") });
    expectAllPass(results);
  });
});

type CompiledEvent = { name: string; handler: string; native?: boolean };
type CompiledNode = { tag?: string; events?: CompiledEvent[]; children?: CompiledNode[] };

function findTag(nodes: CompiledNode[] | undefined, tag: string): CompiledNode | undefined {
  for (const node of nodes ?? []) {
    if (node.tag === tag) return node;
    const inside = findTag(node.children, tag);
    if (inside) return inside;
  }
  return undefined;
}

const page = (template: string) => `<script setup>
import { ref } from 'vue'
const city = ref('cairo')
const quotes = ref(0)
function onChange() { quotes.value = quotes.value + 1 }
</script>
<template>${template}</template>`;

describe("compiler: events keep their own identity", () => {
  it("leaves v-model's event and the author's separate, in template order", async () => {
    const compiled = compileVueSource(page('<select v-model="city" @change="onChange"><option value="a">A</option></select>'), { file: "A.vue", id: "m1", name: "A" }) as unknown as { template: CompiledNode[] };
    const select = findTag(compiled.template, "select");
    const events = (select?.events ?? []).filter((event) => event.name === "change");
    expect(events).toHaveLength(2);
    expect(events[0].handler).toMatch(/^__rx_inline_/);
    expect(events[1].handler).toBe("onChange");
  });

  it("keeps the author's event first when it is written first", async () => {
    const compiled = compileVueSource(page('<select @change="onChange" v-model="city"><option value="a">A</option></select>'), { file: "B.vue", id: "m2", name: "B" }) as unknown as { template: CompiledNode[] };
    const select = findTag(compiled.template, "select");
    const events = (select?.events ?? []).filter((event) => event.name === "change");
    expect(events.map((event) => event.handler)[0]).toBe("onChange");
  });

  it("keeps a component's model listener and the author's native listener apart", async () => {
    const source = `<script setup>
import { ref } from 'vue'
const city = ref('cairo')
function onChange() {}
</script>
<template><Child v-model="city" @input="onChange" /></template>`;
    const compiled = compileVueSource(source, { file: "C.vue", id: "m3", name: "C" }) as unknown as { template: CompiledNode[] };
    const child = findTag(compiled.template, "Child");
    const inputs = (child?.events ?? []).filter((event) => event.name === "input");
    expect(inputs).toHaveLength(2);
    expect(inputs.filter((event) => event.native === true)).toHaveLength(1);
    expect(inputs.filter((event) => !event.native)).toHaveLength(1);
  });
});

describe("client runtime: event locals survive arbitrary text", () => {
  it("passes a local whose value contains a pipe to every handler", async () => {
    const results = await runClientEngineProbe(`${SETUP("")}
      globalThis.__seen = [];
      globalThis.__RESUX_RESUME_PAGE_SCOPES__();
      await sleep(60);
      fire();
      await sleep(120);
      const seen = globalThis.__seen;
      t("both handlers saw the pipe local", JSON.stringify(seen) === JSON.stringify(["a|b", "a|b"]), JSON.stringify(seen));
    `, {
      documentHtml: MARKUP(
        'data-rx-on-change="s1:m1:first s1:m1:second"',
        ' data-rx-locals-change=\'[{"q":"a|b"},{"q":"a|b"}]\'',
      ),
    });
    expectAllPass(results);
  });
});

describe("client runtime: a gating modifier stays on its own entry", () => {
  it("runs the ungated entry on a plain change and both on a ctrl change", async () => {
    const results = await runClientEngineProbe(`${SETUP("")}
      globalThis.__RESUX_RESUME_PAGE_SCOPES__();
      await sleep(60);
      fire();
      await sleep(120);
      const plain = globalThis.__calls.slice();
      globalThis.__calls.length = 0;
      document.querySelector("#city").dispatchEvent(new KeyboardEvent("change", { bubbles: true, ctrlKey: true }));
      await sleep(120);
      const withCtrl = globalThis.__calls.slice();
      t("plain change ran only the ungated entry", JSON.stringify(plain) === JSON.stringify(["first"]), JSON.stringify(plain));
      t("ctrl change ran both", JSON.stringify(withCtrl) === JSON.stringify(["first", "second"]), JSON.stringify(withCtrl));
    `, { documentHtml: MARKUP('data-rx-on-change="s1:m1:first s1:m1:second"', ' data-rx-mod-change-each="|ctrl"') });
    expectAllPass(results);
  });
});

describe("renderer: the event-level attribute carries only event-level modifiers", () => {
  it("keeps a gating modifier out of the bootstrap's attribute", async () => {
    const { defineComponent, renderAppAsync } = await import("resuxjs/runtime");
    const page = defineComponent({
      id: "p1", name: "CtrlPage", file: "CtrlPage.vue", handlers: ["model", "author"],
      template: [{
        type: "element", tag: "select", attrs: [{ kind: "static", name: "id", value: "city" }],
        events: [
          { name: "change", handler: "model", modifiers: [] },
          { name: "change", handler: "author", modifiers: ["ctrl"] }
        ],
        children: []
      }] as never,
      async script(ctx: any) {
        const city = ctx.ref("cairo");
        function model(event: Event) { city.value = (event.target as HTMLSelectElement).value; }
        function author() {}
        return { city, model, author };
      }
    });
    const result = await renderAppAsync({
      page,
      components: {} as never,
      modules: { p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
    });
    const html = String(result.html);
    const onAttributes = html.match(/data-rx-on-change="[^"]*"/g) ?? [];
    expect(onAttributes, "the select should carry one handler attribute").toHaveLength(1);
    expect(onAttributes[0]).toContain("model");
    expect(onAttributes[0]).toContain("author");
    // The bootstrap acts on this attribute. A gating modifier here would drop the whole event for the model handler
    // too, which is the regression this pins: ctrl belongs to the author's entry only.
    const eventLevel = html.match(/data-rx-mod-change="([^"]*)"/);
    expect(eventLevel?.[1] ?? "", "ctrl must not reach the event-level attribute").not.toContain("ctrl");
    const each = html.match(/data-rx-mod-change-each="([^"]*)"/);
    expect(each?.[1], "the per-handler list should carry ctrl on the author's entry").toBe("|ctrl");
  });

  // With one handler there is nothing to disagree with, so the attribute the bootstrap reads is also the list the
  // dispatcher gates on - exactly what the page wrote before one event name could carry several handlers. Writing
  // only the event-level union here would silently ungate a lone .ctrl, .self or .once handler.
  it("keeps a lone handler's own gating modifier on the attribute", async () => {
    const { defineComponent, renderAppAsync } = await import("resuxjs/runtime");
    const page = defineComponent({
      id: "p2", name: "LonePage", file: "LonePage.vue", handlers: ["author"],
      template: [{
        type: "element", tag: "select", attrs: [{ kind: "static", name: "id", value: "city" }],
        events: [{ name: "change", handler: "author", modifiers: ["ctrl"] }],
        children: []
      }] as never,
      async script(ctx: any) {
        function author() {}
        return { author };
      }
    });
    const result = await renderAppAsync({
      page,
      components: {} as never,
      modules: { p2: "/p2.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
    });
    const html = String(result.html);
    expect(html.match(/data-rx-mod-change="([^"]*)"/)?.[1], "a lone handler keeps ctrl").toBe("ctrl");
    expect(html, "no per-entry list is written for one handler").not.toContain("data-rx-mod-change-each");
  });

  it("keeps a lone fallthrough handler's gating modifier too", async () => {
    const { defineComponent, renderAppAsync } = await import("resuxjs/runtime");
    const field = defineComponent({
      id: "f2", name: "Field", file: "Field.vue", handlers: [],
      template: [{ type: "element", tag: "select", attrs: [{ kind: "static", name: "id", value: "city" }], events: [], children: [] }] as never,
      async script() { return {}; }
    });
    const page = defineComponent({
      id: "p3", name: "FallthroughPage", file: "FallthroughPage.vue", handlers: ["author"],
      template: [{
        type: "element", tag: "Field", attrs: [],
        events: [{ name: "change", handler: "author", modifiers: ["ctrl"], native: true }],
        children: []
      }] as never,
      async script() {
        function author() {}
        return { author };
      }
    });
    const result = await renderAppAsync({
      page,
      components: { Field: field } as never,
      modules: { p3: "/p3.mjs", f2: "/f2.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never
    });
    expect(String(result.html).match(/data-rx-mod-change="([^"]*)"/)?.[1], "a lone fallthrough handler keeps ctrl").toBe("ctrl");
  });
});
