import { describe, expect, it } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The parent's re-render reaches the children it rendered itself, by position. It used to count them from the
// order of the scope records, which is not that order: a component the server did not render (a client-only
// one) has no record, so every ordinal after it pointed one child too far and one child's props were written
// into another. The server now records each child's position and tag, a block's children are marked as the
// block's own, and a position with no child does nothing instead of guessing.

const setup = `
  const child = createClientComponent({
    id: "m1", name: "Child", handlers: [], declaredProps: ["label"],
    template: [{ type: "element", tag: "p", attrs: [], events: [], children: [{ type: "interpolation", expression: "props.label", bindingId: "b1" }] }],
    async script(ctx) { const props = ctx.defineProps(); return { props }; }
  });
  globalThis.importComponent = async () => child;
  globalThis.__RESUX__ = { route: { path: "/" }, modules: { p1: "/p1.mjs", m1: "/m1.mjs" }, componentIds: { Child: "m1" }, scopes: {
    s1: { id: "s1", moduleId: "p1", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
    s2: { id: "s2", moduleId: "m1", parentScopeId: "s1", childOrdinal: 1, childTag: "Child", props: { label: "one" }, state: {}, globalStateKeys: [], asyncData: {} },
    s3: { id: "s3", moduleId: "m1", parentScopeId: "s1", childOrdinal: 2, childTag: "Child", props: { label: "two" }, state: {}, globalStateKeys: [], asyncData: {} },
    s4: { id: "s4", moduleId: "m1", parentScopeId: "s1", childOrdinal: 3, childTag: "Child", props: { label: "three" }, state: {}, globalStateKeys: [], asyncData: {} },
    s5: { id: "s5", moduleId: "m1", parentScopeId: "s1", childInBlock: true, childTag: "Child", props: { label: "block" }, state: {}, globalStateKeys: [], asyncData: {} }
  } };
  document.body.innerHTML = '<div id="host"><span data-rx-block="b3"><!--rx-c:s5::Child:0--><p><span data-rx-text="s5:b1">block</span></p><!--/rx-c--></span></div>';
  const labelOf = (id) => globalThis.__RESUX__.scopes[id] && globalThis.__RESUX__.scopes[id].props.label;
`;

describe("client runtime: the parent's child positions map to the children it rendered", () => {
  it("gives the new props to the child at that position, not to the next one", async () => {
    const results = await runClientEngineProbe(`${setup}
      adoptServerChildrenOfBlock(document.querySelector('[data-rx-block]'));
      await refreshClientChildProps("s1", { ordinal: 2, tag: "Child", props: { label: "two-new" } });
      t("the child at position 2 got the prop", labelOf("s3") === "two-new", labelOf("s3"));
      t("the child before it is untouched", labelOf("s2") === "one", labelOf("s2"));
      t("the child after it is untouched", labelOf("s4") === "three", labelOf("s4"));
      t("the block's child is untouched", labelOf("s5") === "block", labelOf("s5"));
    `);
    expectAllPass(results);
  });

  it("reads a comment-range block without walking the whole document for each child", async () => {
    // The same question on a page whose block is a comment range, which has no wrapper element to ask. Reading
    // the document per child made a 200-child block cost hundreds of milliseconds; the answer has to come from
    // the block's own nodes and the child's own siblings, never from a walk rooted at the document.
    const results = await runClientEngineProbe(`${setup}
      document.body.innerHTML = '<div id="host"><!--rx-block:b7--><!--rx-c:s5::Child:0--><p><span data-rx-text="s5:b1">block</span></p><!--/rx-c--><!--/rx-block--></div>';
      const host = document.getElementById('host');
      const start = [...host.childNodes].find((n) => n.nodeType === 8 && n.data === 'rx-block:b7');
      const end = [...host.childNodes].find((n) => n.nodeType === 8 && n.data === '/rx-block');
      const nodes = [];
      for (let node = start.nextSibling; node && node !== end; node = node.nextSibling) nodes.push(node);
      const roots = [];
      const realWalker = document.createTreeWalker.bind(document);
      document.createTreeWalker = (root, ...rest) => { roots.push(root); return realWalker(root, ...rest); };
      adoptServerChildrenOfBlock(nodes, 'range:b7');
      document.createTreeWalker = realWalker;
      const documentWalks = roots.filter((root) => root === document).length;
      t("no walk was rooted at the document", documentWalks === 0, String(documentWalks) + " of " + roots.length + " walks");
      t("the block's child was adopted", globalThis.__RESUX__.scopes.s5.props.label === "block");
    `);
    expectAllPass(results);
  });

  it("never looks outside an element-wrapped block, so a page without comment ranges pays no document walk", async () => {
    // The ownership question is asked once per held child. When the answer could only come from a comment range,
    // an earlier version read the whole document for every child, which cost children multiplied by page size.
    // The block in this page is wrapped in a span, so the element answer is enough and nothing may walk the
    // document: every tree walk taken during the patch has to stay inside the block.
    const results = await runClientEngineProbe(`${setup}
      const block = document.querySelector('[data-rx-block]');
      const roots = [];
      const realWalker = document.createTreeWalker.bind(document);
      document.createTreeWalker = (root, ...rest) => { roots.push(root); return realWalker(root, ...rest); };
      adoptServerChildrenOfBlock(block);
      document.createTreeWalker = realWalker;
      const outside = roots.filter((root) => root !== block && !block.contains(root));
      t("no walk reached outside the block", outside.length === 0, String(roots.length) + " walks, " + outside.length + " outside");
      t("the patch still adopted the block's child", globalThis.__RESUX__.scopes.s5.props.label === "block");
    `);
    expectAllPass(results);
  });

  it("writes nothing when no child sits at that position", async () => {
    const results = await runClientEngineProbe(`${setup}
      adoptServerChildrenOfBlock(document.querySelector('[data-rx-block]'));
      await refreshClientChildProps("s1", { ordinal: 0, tag: "Child", props: { label: "nowhere" } });
      const written = ["s2", "s3", "s4", "s5"].filter((id) => labelOf(id) === "nowhere");
      t("no child was written", written.length === 0, JSON.stringify(written));
    `);
    expectAllPass(results);
  });

  it("does not reach a child of another tag at the same position", async () => {
    const results = await runClientEngineProbe(`${setup}
      adoptServerChildrenOfBlock(document.querySelector('[data-rx-block]'));
      await refreshClientChildProps("s1", { ordinal: 2, tag: "Other", props: { label: "wrong-tag" } });
      t("the child kept its value", labelOf("s3") === "two", labelOf("s3"));
    `);
    expectAllPass(results);
  });

  it("does nothing when a block removed the component and the positions moved", async () => {
    const results = await runClientEngineProbe(`${setup}
      delete globalThis.__RESUX__.scopes.s2;
      await refreshClientChildProps("s1", { ordinal: 1, tag: "Child", props: { label: "moved" } });
      const written = ["s3", "s4"].filter((id) => labelOf(id) === "moved");
      t("no child took the removed child's props", written.length === 0, JSON.stringify(written));
    `);
    expectAllPass(results);
  });

  it("does not throw when the child's scope goes away during the import", async () => {
    const results = await runClientEngineProbe(`${setup}
      let threw = null;
      globalThis.importComponent = async () => { delete globalThis.__RESUX__.scopes.s3; return child; };
      try {
        await refreshClientChildProps("s1", { ordinal: 2, tag: "Child", props: { label: "gone" } });
      } catch (error) { threw = error; }
      t("no error escaped", threw === null, threw && String(threw && threw.message || threw));
      t("the released scope stays released", globalThis.__RESUX__.scopes.s3 === undefined, JSON.stringify(globalThis.__RESUX__.scopes.s3));
    `);
    expectAllPass(results);
  });
});

describe("client runtime: a child the parent rendered into a slot is one of its positions", () => {
  // A component inside a <slot> is rendered by the page that owns the slot content, so the server records it
  // in the page's position list, after the wrapper that provides the slot. Its props come from the page's
  // patch like any other child's; it is not reached through the wrapper's scope.
  const slotSetup = `
    const child = createClientComponent({
      id: "m1", name: "Child", handlers: [], declaredProps: ["label"],
      template: [{ type: "element", tag: "p", attrs: [], events: [], children: [{ type: "interpolation", expression: "props.label", bindingId: "b1" }] }],
      async script(ctx) { const props = ctx.defineProps(); return { props }; }
    });
    globalThis.importComponent = async () => child;
    globalThis.__RESUX__ = { route: { path: "/" }, modules: { p1: "/p1.mjs", m1: "/m1.mjs", m2: "/m2.mjs" }, componentIds: { Child: "m1", Wrapper: "m2" }, scopes: {
      s1: { id: "s1", moduleId: "p1", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
      s2: { id: "s2", moduleId: "m2", parentScopeId: "s1", childOrdinal: 0, childTag: "Wrapper", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
      s3: { id: "s3", moduleId: "m1", parentScopeId: "s1", childOrdinal: 1, childTag: "Child", props: { label: "one" }, state: {}, globalStateKeys: [], asyncData: {} }
    } };
    document.body.innerHTML = '<div id="host"><div data-rx-child="s2"><p><span data-rx-text="s3:b1">one</span></p></div></div>';
    const labelOf = (id) => globalThis.__RESUX__.scopes[id] && globalThis.__RESUX__.scopes[id].props.label;
  `;

  it("gives the slot child its new props at the position after the wrapper", async () => {
    const results = await runClientEngineProbe(`${slotSetup}
      await refreshClientChildProps("s1", { ordinal: 1, tag: "Child", props: { label: "two" } });
      t("the slot child got the new prop", labelOf("s3") === "two", labelOf("s3"));
    `);
    expectAllPass(results);
  });

  it("does not write the slot child's props into the wrapper's scope", async () => {
    const results = await runClientEngineProbe(`${slotSetup}
      await refreshClientChildProps("s1", { ordinal: 1, tag: "Child", props: { label: "two" } });
      const wrapper = globalThis.__RESUX__.scopes.s2;
      t("the wrapper kept its own props", Object.keys(wrapper.props).length === 0, JSON.stringify(wrapper.props));
    `);
    expectAllPass(results);
  });
});

describe("compiler: declared props reach the component scope", () => {
  const code = (source: string) => Object.values(compileVueSource(source, { file: "Child.vue", id: "m1", name: "Child" }) as Record<string, unknown>)
    .filter((value) => typeof value === "string")
    .join("\n");

  it("puts the props on the scope when the author did not assign defineProps", () => {
    const compiled = code(`<script setup>\ndefineProps({ label: { type: String, default: "" } })\n</script>\n<template><span>{{ label }}</span></template>`);
    expect(compiled).toContain("const __rx_props = __ctx.defineProps();");
    expect(compiled).toContain("props: __rx_props");
  });

  it("leaves the author's own props binding alone", () => {
    const compiled = code(`<script setup>\nconst props = defineProps({ label: String })\nconst shown = ref(props.label)\n</script>\n<template><span>{{ shown }}</span></template>`);
    expect(compiled).not.toContain("__rx_props");
  });

  it("adds nothing to a component without props", () => {
    const compiled = code(`<script setup>\nconst text = ref("hi")\n</script>\n<template><span>{{ text }}</span></template>`);
    expect(compiled).not.toContain("__rx_props");
  });
});
