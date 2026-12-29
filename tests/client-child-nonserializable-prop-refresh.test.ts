import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { getClientRuntimeSource, getClientRuntimeMediaSource } from "resuxjs/runtime";
import { nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// A child re-renders when its props change, and the decision compares a string. JSON alone loses a Map ({}), a Set
// ({}) and a Date (a string), so a prop that changed from one Map to another compared equal and the child kept
// rendering the old props with nothing said about it. The server refuses such a prop outright; the client has to at
// least notice the change.

const runtimeExport = "\nexport { applyPatches };\n";

const childModule = (runtimeUrl: string) => `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
function describeValue(value) {
  if (value instanceof Map) return "map:" + Array.from(value.keys()).join(",");
  if (value instanceof Date) return "date:" + value.toISOString();
  return "plain:" + JSON.stringify(value);
}
const component = createClientComponent({
  id: "m2",
  name: "Item",
  file: "Item.vue",
  declaredProps: ["m"],
  script: async function (ctx) { return { m: ctx.props.m }; },
  template: [{ type: "element", tag: "span", attrs: [], events: [], children: [{ type: "interpolation", expression: "m", bindingId: "b0" }] }],
  handlers: [],
});
const originalRender = component.render;
component.render = function (record) {
  globalThis.__rxChildRenders.push(describeValue(record.props.m));
  return originalRender.call(component, record);
};
export default component;
`;

async function mount(initialProps: Record<string, unknown>) {
  const tempDir = path.join(os.tmpdir(), `resux-child-nonserializable-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const runtimeUrl = pathToFileURL(runtimeFile).href;
  await writeFile(runtimeFile, getClientRuntimeSource() + runtimeExport, "utf8");
  await writeFile(path.join(tempDir, "media.mjs"), getClientRuntimeMediaSource(), "utf8");
  const childFile = path.join(tempDir, "item.mjs");
  await writeFile(childFile, childModule(runtimeUrl), "utf8");

  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `<div id="__resux"><span data-rx-page=""><span data-rx-text="s4:b0">x</span></span></div>`;

  const payload = {
    route: { path: "/", params: {}, query: {} },
    scopes: {
      s2: { id: "s2", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
      s4: {
        id: "s4",
        moduleId: "m2",
        props: initialProps,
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
    __rxChildRenders: [] as string[],
  });

  const runtime = await import(`${runtimeUrl}?test=${nextRuntimeImportQuery()}`);
  return {
    runtime,
    parentScopeId: "s2",
    renders: () => (globalThis as Record<string, any>).__rxChildRenders as string[],
  };
}

const childPatch = (props: Record<string, unknown>) => ({ type: "child", ordinal: 0, tag: "Item", props });

async function settle(ms = 200) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("a child whose prop is not a plain JSON value", () => {
  it("re-renders when its prop changes from one Map to another", async () => {
    const { runtime, parentScopeId, renders } = await mount({ m: new Map([["a", 1]]) });
    const applyPatches = (runtime as unknown as { applyPatches: (scopeId: string, patches: unknown[]) => void }).applyPatches;

    applyPatches(parentScopeId, [childPatch({ m: new Map([["a", 1]]) })]);
    await settle();
    const afterSame = renders().length;

    applyPatches(parentScopeId, [childPatch({ m: new Map([["b", 2]]) })]);
    await settle();

    expect(renders().length).toBeGreaterThan(afterSame);
    expect(renders().at(-1)).toBe("map:b");
  });

  it("re-renders when its prop changes from one Date to another", async () => {
    const { runtime, parentScopeId, renders } = await mount({ m: new Date("2026-01-01T00:00:00Z") });
    const applyPatches = (runtime as unknown as { applyPatches: (scopeId: string, patches: unknown[]) => void }).applyPatches;

    applyPatches(parentScopeId, [childPatch({ m: new Date("2026-01-01T00:00:00Z") })]);
    await settle();
    const afterSame = renders().length;

    applyPatches(parentScopeId, [childPatch({ m: new Date("2026-06-01T00:00:00Z") })]);
    await settle();

    expect(renders().length).toBeGreaterThan(afterSame);
    expect(renders().at(-1)).toBe("date:2026-06-01T00:00:00.000Z");
  });

  it("still leaves a child alone when a plain prop arrives unchanged", async () => {
    const { runtime, parentScopeId, renders } = await mount({ m: { a: 1 } });
    const applyPatches = (runtime as unknown as { applyPatches: (scopeId: string, patches: unknown[]) => void }).applyPatches;

    applyPatches(parentScopeId, [childPatch({ m: { a: 1 } })]);
    await settle();
    const afterFirst = renders().length;

    applyPatches(parentScopeId, [childPatch({ m: { a: 1 } })]);
    await settle();

    expect(renders().length).toBe(afterFirst);
  });
});
