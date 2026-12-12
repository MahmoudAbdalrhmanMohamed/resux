import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getClientRuntimeSource, getClientRuntimeMediaSource } from "resuxjs/runtime";
import { nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// A component the server rendered directly, as one of its parent's own children, keeps its DOM and its state; a
// parent re-render sends it the props it now has and it renders again only when those props actually changed. The
// parent's patches carry a position (the ordinal the server recorded), not a scope id, because the browser counts
// the children itself, and the order of the scope records in the payload is not that order.
//
// This drives applyPatches directly, which is the seam the refresh happens on: the patch list is applied in the
// order it arrives, so a reversed list must still resolve each patch to the right child, and a patch that repeats
// the props a child already has must not render it.

const runtimeExport = "\nexport { applyPatches };\n";

const childModule = (runtimeUrl: string) => `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const component = createClientComponent({
  id: "m2",
  name: "Item",
  file: "Item.vue",
  declaredProps: ["n"],
  script: async function (ctx) {
    // A scope is created for a child before the refresh decides whether to render it, so a script run is the
    // signal that the decision point has been reached: after that, zero renders means the props were unchanged.
    globalThis.__rxChildScripts.push(ctx.props.n);
    return { n: ctx.props.n };
  },
  template: [{ type: "element", tag: "span", attrs: [], events: [], children: [{ type: "interpolation", expression: "n", bindingId: "b0" }] }],
  handlers: [],
});
const originalRender = component.render;
component.render = function (record) {
  globalThis.__rxChildRenders.push({ scopeId: record.scopeId, props: JSON.parse(JSON.stringify(record.props ?? {})) });
  return originalRender.call(component, record);
};
export default component;
`;

async function mount() {
  const tempDir = path.join(os.tmpdir(), `resux-child-refresh-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const runtimeUrl = pathToFileURL(runtimeFile).href;
  await writeFile(runtimeFile, getClientRuntimeSource() + runtimeExport, "utf8");
  await writeFile(path.join(tempDir, "media.mjs"), getClientRuntimeMediaSource(), "utf8");

  const childFile = path.join(tempDir, "item.mjs");
  await writeFile(childFile, childModule(runtimeUrl), "utf8");

  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `<div id="__resux"><span data-rx-page=""><span data-rx-text="s4:b0">1</span><span data-rx-text="s5:b0">1</span></span></div>`;

  // Two children of one parent. Their records are listed newest-first, the opposite of the order the parent
  // rendered them in, so a refresh that matched by record order would give each child the other's props.
  const payload = {
    route: { path: "/", params: {}, query: {} },
    scopes: {
      s2: { id: "s2", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
      s5: {
        id: "s5",
        moduleId: "m2",
        props: { n: 1 },
        state: {},
        globalStateKeys: [],
        asyncData: {},
        parentScopeId: "s2",
        childOrdinal: 1,
        childTag: "Item",
      },
      s4: {
        id: "s4",
        moduleId: "m2",
        props: { n: 1 },
        state: {},
        globalStateKeys: [],
        asyncData: {},
        parentScopeId: "s2",
        childOrdinal: 0,
        childTag: "Item",
      },
    },
    modules: { m2: pathToFileURL(childFile).href },
    config: { public: {} },
  };

  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    fetch: async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    __RESUX__: payload,
    __RESUX_INSTALLED__: false,
    __rxChildRenders: [] as Array<{ scopeId: string; props: Record<string, unknown> }>,
    __rxChildScripts: [] as unknown[],
  });

  const runtime = await import(`${runtimeUrl}?test=${nextRuntimeImportQuery()}`);

  // Read the parent and the two positions out of the payload rather than assuming them: a fixture that hardcoded
  // the parent scope id or ordinal 0 is how an earlier attempt tested a block child, whose scope id is skipped here.
  const children = Object.values(payload.scopes).filter((scope) => "childOrdinal" in scope);
  const parentScopeId = String((children[0] as { parentScopeId: string }).parentScopeId);
  const ordinals = children
    .map((scope) => ({ ordinal: Number((scope as { childOrdinal: number }).childOrdinal), id: String(scope.id) }))
    .sort((left, right) => left.ordinal - right.ordinal);

  return {
    runtime,
    payload,
    parentScopeId,
    ordinals,
    renders: () => (globalThis as Record<string, any>).__rxChildRenders,
    scripts: () => (globalThis as Record<string, any>).__rxChildScripts as unknown[],
  };
}

function childPatch(ordinal: number, n: number) {
  return { type: "child", ordinal, tag: "Item", props: { n } };
}

async function settle(ms = 150) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("refresh of a directly-rendered child", () => {
  it("renders a child once when its props change and not at all when they do not, whatever order the patches arrive in", async () => {
    const { runtime, parentScopeId, ordinals, renders, scripts } = await mount();
    const applyPatches = (runtime as unknown as { applyPatches: (scopeId: string, patches: unknown[]) => void }).applyPatches;
    expect(ordinals.map((entry) => entry.ordinal)).toEqual([0, 1]);

    // The same props, delivered last-first: every child already has them, so nothing renders.
    applyPatches(parentScopeId, [childPatch(ordinals[1].ordinal, 1), childPatch(ordinals[0].ordinal, 1)]);
    // Both children were resumed (their scripts ran), so the refresh reached its decision for each of them.
    const resumed = Date.now() + 3000;
    while (scripts().length < 2 && Date.now() < resumed) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(scripts()).toHaveLength(2);
    expect(renders()).toHaveLength(0);

    // A real change on the first child only, again last-first: exactly one render, and it is that child's.
    applyPatches(parentScopeId, [childPatch(ordinals[1].ordinal, 1), childPatch(ordinals[0].ordinal, 2)]);
    const deadline = Date.now() + 3000;
    while (renders().length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await settle();
    expect(renders()).toHaveLength(1);
    expect(renders()[0].scopeId).toBe(ordinals[0].id);
    expect(renders()[0].props).toEqual({ n: 2 });
  });
});
