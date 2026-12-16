import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { defineComponent, getClientRuntimeSource, renderAppAsync, renderClientPatches, type TemplateNode } from "resuxjs/runtime";

// A transition group pairs the children it has with the children that arrive, so it can keep a node instead of
// replacing it. It used to learn each child's key by reading data-key back out of the DOM, which meant anything that
// rewrote a block's children - an island, a raw HTML patch - silently turned reuse into a remount with nothing in the
// log. The key now travels in the payload: the server records the keys of each block it rendered, and a block patch
// carries the keys of the children it brings. Nothing reads a key off an element any more.

const groupNode = (items = "items.value"): TemplateNode => ({
  type: "element", tag: "TransitionGroup", events: [],
  attrs: [
    { kind: "static", name: "tag", value: "ul" },
    { kind: "static", name: "name", value: "fade" },
  ],
  children: [{
    type: "element", tag: "li", events: [],
    attrs: [{ kind: "dynamic", name: "key", value: "row" }],
    for: { source: items, value: "row", blockId: "b0" },
    children: [{ type: "interpolation", expression: "row", bindingId: "b1" }],
  }],
}) as TemplateNode;

const pageNode = (): TemplateNode[] => ([{
  type: "element", tag: "main", attrs: [], events: [],
  children: [groupNode()],
}] as TemplateNode[]);

async function render(items: string[]) {
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [],
    template: pageNode(),
    async script(ctx) { return { items: ctx.ref(items) }; },
  });
  return renderAppAsync({
    page, components: {}, modules: { p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

function openClient(html: string, payload: unknown) {
  const window = new Window({ url: "http://localhost/" });
  const source = getClientRuntimeSource()
    .replaceAll("import.meta", "({env:{DEV:false}})")
    .replace(/^export \{[^}]*\};?\s*$/gm, "")
    .replace(/^export (?=(async )?(function|const|let|var|class))/gm, "");
  window.eval(source);
  window.eval(`globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(payload))}"));`);
  window.eval(`document.body.innerHTML = decodeURIComponent("${encodeURIComponent(html)}");`);
  return window;
}

// A v-if child inside a transition group is an ordinary pattern, and its block has to record its key the same way a
// v-for block does. It did not, so its first patch had no previous keys, every child counted as new, and an unchanged
// key entered again on every patch.
const conditionalGroupNode = (): TemplateNode => ({
  type: "element", tag: "TransitionGroup", events: [],
  attrs: [
    { kind: "static", name: "tag", value: "ul" },
    { kind: "static", name: "name", value: "fade" },
  ],
  children: [{
    type: "element", tag: "li", events: [],
    attrs: [{ kind: "static", name: "key", value: "x" }],
    if: { expression: "shown.value", blockId: "b1" },
    children: [{ type: "text", value: "x" }],
  }],
}) as TemplateNode;

// Two shapes on purpose: nested inside a plain element, and as the page's own root. Both reach the async renderer today
// - the sync if-branch is marked and proven unreachable in src/runtime/index.ts - but the two shapes differ in how the
// block is reached, and a change that made one of them take the sync path would fail here rather than silently lose
// the record.
const conditionalPageNode = (nested = true): TemplateNode[] => (nested
  ? [{ type: "element", tag: "main", attrs: [], events: [], children: [conditionalGroupNode()] }]
  : [conditionalGroupNode()]) as TemplateNode[];

async function renderConditional(shown = true, nested = true) {
  const page = defineComponent({
    id: "p2", name: "Page", file: "Page.vue", handlers: [],
    template: conditionalPageNode(nested),
    async script(ctx) { return { shown: ctx.ref(shown) }; },
  });
  return renderAppAsync({
    page, components: {}, modules: { p2: "/p2.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

async function expectUnchangedIfChildDoesNotEnter(html: string, payload: unknown) {
  const window = openClient(html, payload);
  try {
    const results = await window.eval(`(async () => {
      const out = [];
      const t = (name, pass, detail) => out.push({ name, pass: !!pass, detail: String(detail) });
      const group = () => document.querySelector("ul[data-rx-transition]");
      const entering = () => Array.from(group().children).filter((child) => child.className.indexOf("fade-enter") !== -1);
      applyPatches("s0", [{ type: "block", id: "b1", keys: ["x"], value: '<li data-rx-text="b2">x</li>' }]);
      t("an unchanged v-if child does not enter", entering().length === 0, group().innerHTML);
      return out;
    })()`);
    const failures = (results as { name: string; pass: boolean; detail: string }[]).filter((entry) => !entry.pass);
    expect(failures.map((entry) => `${entry.name} :: ${entry.detail}`)).toEqual([]);
  } finally {
    await window.happyDOM.close();
  }
}

describe("a transition group's child keys travel in the payload", () => {
  it("records a v-if child's key, so an unchanged key does not enter again", async () => {
    for (const nested of [true, false]) {
      const { html, payload } = await renderConditional(true, nested);
      const blocks = (payload as { blocks?: Record<string, string[]> }).blocks ?? {};
      const keyed = Object.entries(blocks).find(([, keys]) => keys.includes("x"));
      expect(keyed?.[1], `${nested ? "nested" : "root"} :: ${JSON.stringify(payload).slice(0, 600)}`).toEqual(["x"]);
      await expectUnchangedIfChildDoesNotEnter(html, payload);
    }
  });

  it("records an empty list when a v-if child is not rendered", async () => {
    for (const nested of [true, false]) {
      const { payload } = await renderConditional(false, nested);
      const blocks = (payload as { blocks?: Record<string, string[]> }).blocks ?? {};
      // The record still exists and is empty: a hidden child is not a child that entered, and a later patch that shows
      // it has to see "nothing before" rather than no record at all.
      const entries = Object.entries(blocks).filter(([, keys]) => keys.length === 0);
      expect(entries.length, `${nested ? "nested" : "root"} :: ${JSON.stringify(payload).slice(0, 600)}`).toBe(1);
    }
  });

  it("keeps the entered-once claim for a nested v-if child", async () => {
    const { html, payload } = await renderConditional();
    await expectUnchangedIfChildDoesNotEnter(html, payload);
  });

  it("the exported patch producer agrees with the runtime's: keys on the block, no attr patch for a key", () => {
    const patches = renderClientPatches(pageNode(), { items: { value: ["a", "b"] } }, "s0") as Array<{ type: string; attr?: string; keys?: string[] }>;
    const block = patches.find((patch) => patch.type === "block");
    expect(block?.keys).toEqual(["a", "b"]);
    expect(patches.filter((patch) => patch.attr === "key")).toEqual([]);
  });

  it("server: records each block's child keys and writes no per-child key attribute", async () => {
    const { html, payload } = await render(["a", "b"]);
    const blocks = (payload as { blocks?: Record<string, string[]> }).blocks;
    expect(blocks, JSON.stringify(payload).slice(0, 600)).toBeTruthy();
    const keyed = Object.entries(blocks ?? {}).find(([, keys]) => keys.includes("a"));
    expect(keyed?.[1]).toEqual(["a", "b"]);
    expect(html).not.toMatch(/data-key=/);
    expect(html).not.toMatch(/\skey="/);
  });

  it("client: a block patch carries the keys of the children it brings", async () => {
    const { html, payload } = await render(["a", "b"]);
    const window = openClient(html, payload);
    try {
      const patches = window.eval(`JSON.stringify(renderClientPatches(${JSON.stringify(pageNode())}, { items: { value: ["a", "b"] } }, "", "s0", "p1"))`) as string;
      const block = (JSON.parse(patches) as Array<{ type: string; id?: string; keys?: string[] }>).find((patch) => patch.type === "block");
      expect(block?.keys).toEqual(["a", "b"]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it("client: reorder enters nothing, add enters one, remove leaves one", async () => {
    const { html, payload } = await render(["a", "b"]);
    const window = openClient(html, payload);
    try {
      const results = await window.eval(`(async () => {
        const out = [];
        const t = (name, pass, detail) => out.push({ name, pass: !!pass, detail: String(detail) });
        const group = () => document.querySelector("main > ul");
        const entering = () => Array.from(group().children).filter((child) => child.className.indexOf("fade-enter") !== -1);
        const leaving = () => Array.from(group().children).filter((child) => child.getAttribute("data-rx-transition-leaving") === "true");
        const patch = (keys, value) => applyPatches("s0", [{ type: "block", id: "b0", keys, value }]);

        // Reorder: the same two keys in the other order. Nothing enters and nothing leaves.
        patch(["b", "a"], '<li data-rx-text="b1">b</li><li data-rx-text="b1">a</li>');
        t("reorder enters nothing", entering().length === 0, group().innerHTML);
        t("reorder leaves nothing", leaving().length === 0, group().innerHTML);
        t("reorder shows the new order", group().textContent === "ba", group().innerHTML);

        // Add: one key that was not there is the only child that enters.
        patch(["b", "a", "c"], '<li data-rx-text="b1">b</li><li data-rx-text="b1">a</li><li data-rx-text="b1">c</li>');
        t("add enters exactly the new child", entering().length === 1 && entering()[0].textContent === "c", group().innerHTML);
        t("add leaves nothing", leaving().length === 0, group().innerHTML);

        // Remove: the one key that went away is the only child that leaves.
        patch(["b", "a"], '<li data-rx-text="b1">b</li><li data-rx-text="b1">a</li>');
        t("remove enters nothing", entering().length === 0, group().innerHTML);
        t("remove leaves exactly the removed child", leaving().length === 1 && leaving()[0].textContent === "c", group().innerHTML);
        return out;
      })()`);
      const failures = (results as { name: string; pass: boolean; detail: string }[]).filter((entry) => !entry.pass);
      expect(failures.map((entry) => `${entry.name} :: ${entry.detail}`)).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });

  it("client: a raw rewrite of the block's children keeps reuse, because the keys are not in the DOM", async () => {
    const { html, payload } = await render(["a", "b"]);
    const window = openClient(html, payload);
    try {
      const results = await window.eval(`(async () => {
        const out = [];
        const t = (name, pass, detail) => out.push({ name, pass: !!pass, detail: String(detail) });
        const group = () => document.querySelector("main > ul");
        // Something outside the runtime rewrites the children: the markup loses every attribute the runtime wrote.
        group().innerHTML = "<li>a</li><li>b</li>";
        applyPatches("s0", [{ type: "block", id: "b0", keys: ["a", "b"], value: '<li data-rx-text="b1">a</li><li data-rx-text="b1">b</li>' }]);
        const entering = Array.from(group().children).filter((child) => child.className.indexOf("fade-enter") !== -1);
        t("no child enters after a rewrite, because the keys came from the payload", entering.length === 0, group().innerHTML);
        t("nothing leaves after a rewrite", !group().querySelector('[data-rx-transition-leaving="true"]'), group().innerHTML);
        t("the block still shows both children", group().children.length === 2 && group().textContent === "ab", group().innerHTML);
        return out;
      })()`);
      const failures = (results as { name: string; pass: boolean; detail: string }[]).filter((entry) => !entry.pass);
      expect(failures.map((entry) => `${entry.name} :: ${entry.detail}`)).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});
