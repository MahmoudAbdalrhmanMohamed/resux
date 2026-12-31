import { mkdir, readFile, writeFile } from "node:fs/promises";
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

const runtimeExport = "\nexport { applyPatches, isNonSerializablePropValue, stableChildJson };\n";

const childModule = (runtimeUrl: string) => `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
function describeValue(value) {
  if (value instanceof Map) return "map:" + Array.from(value.keys()).join(",");
  if (value instanceof Set) return "set:" + Array.from(value.values()).join(",");
  if (value instanceof Date) return "date:" + value.toISOString();
  return "plain:" + JSON.stringify(value);
}
const component = createClientComponent({
  id: "m2",
  name: "Item",
  file: "Item.vue",
  declaredProps: ["m"],
  script: async function (ctx) { globalThis.__rxChildScripts.push(ctx.props.m); return { m: ctx.props.m }; },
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
    __rxChildScripts: [] as unknown[],
  });

  // Imported without a query, so the child module below resolves the same specifier and both share one instance of
  // the runtime. With a query on the test's side the child imported a second copy, which is a mount that depends on
  // module identity rather than on the runtime - and on windows-latest it did not mount at all.
  const runtime = await import(runtimeUrl);
  return {
    runtime,
    parentScopeId: "s2",
    renders: () => (globalThis as Record<string, any>).__rxChildRenders as string[],
    scripts: () => (globalThis as Record<string, any>).__rxChildScripts as unknown[],
  };
}

const childPatch = (props: Record<string, unknown>) => ({ type: "child", ordinal: 0, tag: "Item", props });

async function settle(ms = 200) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits for a condition instead of sleeping a guessed number of milliseconds. The child module is imported and its
 * script run asynchronously, and windows-latest is slower at both than the machine this was written on: a fixed
 * settle turned "the child has not mounted yet" into "the child never mounted".
 */
async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("a child whose prop is not a plain JSON value", () => {
  it("re-renders when its prop changes from one Map to another", async () => {
    const { runtime, parentScopeId, renders, scripts } = await mount({ m: new Map([["a", 1]]) });
    const applyPatches = (runtime as unknown as { applyPatches: (scopeId: string, patches: unknown[]) => void }).applyPatches;

    applyPatches(parentScopeId, [childPatch({ m: new Map([["a", 1]]) })]);
    await waitFor(() => scripts().length > 0);
    expect(scripts().length, "the child never mounted: the harness created no scope for it, so this case would compare 0 with 0").toBeGreaterThan(0);
    const afterSame = renders().length;

    applyPatches(parentScopeId, [childPatch({ m: new Map([["b", 2]]) })]);
    await waitFor(() => renders().length > afterSame);

    expect(renders().length).toBeGreaterThan(afterSame);
    expect(renders().at(-1)).toBe("map:b");
  });

  // Control, not proof: this passed before the fix as well, because JSON.stringify already turned a Date into its
  // ISO string through toJSON. It stays so the comparison cannot regress for Dates while Map and Set are fixed.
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
  it("re-renders when its prop changes from one Set to another", async () => {
    const { runtime, parentScopeId, renders, scripts } = await mount({ m: new Set(["a"]) });
    const applyPatches = (runtime as unknown as { applyPatches: (scopeId: string, patches: unknown[]) => void }).applyPatches;

    applyPatches(parentScopeId, [childPatch({ m: new Set(["a"]) })]);
    await waitFor(() => scripts().length > 0);
    expect(scripts().length, "the child never mounted: the harness created no scope for it, so this case would compare 0 with 0").toBeGreaterThan(0);
    const afterSame = renders().length;

    applyPatches(parentScopeId, [childPatch({ m: new Set(["b"]) })]);
    await waitFor(() => renders().length > afterSame);

    expect(renders().length).toBeGreaterThan(afterSame);
    expect(renders().at(-1)).toBe("set:b");
  });

  it("compares a circular prop instead of throwing on it, and tells two cycles apart", async () => {
    const first: Record<string, unknown> = { name: "loop" };
    first.self = first;
    const second: Record<string, unknown> = { name: "other" };
    second.self = second;
    const { runtime } = await mount({ m: 1 });
    const stableChildJson = (runtime as unknown as { stableChildJson: (value: unknown) => string }).stableChildJson;

    // Before the fix this threw: the comparison handed the props to JSON.stringify, which refuses a cycle. A prop
    // that points at itself is a mistake, but it must not take the whole patch batch down with it.
    expect(() => stableChildJson({ m: first })).not.toThrow();
    expect(stableChildJson({ m: first })).not.toBe(stableChildJson({ m: second }));
  });

  it("recognises the values the server refuses", async () => {
    const { runtime } = await mount({ m: 1 });
    const isNonSerializable = (runtime as unknown as { isNonSerializablePropValue: (value: unknown) => boolean })
      .isNonSerializablePropValue;

    expect(isNonSerializable(new Map())).toBe(true);
    expect(isNonSerializable(new Set())).toBe(true);
    expect(isNonSerializable(() => 1)).toBe(true);
    expect(isNonSerializable({ a: [1, "two", null] })).toBe(false);
    expect(isNonSerializable("plain")).toBe(false);
  });
  it("stores and compares a child's props with the same function", async () => {
    // The regression this pins: the comparison sorted the keys while the writer that stores meta.propsJson used a
    // bare JSON.stringify, so unchanged props read as changed for any object whose keys are not already sorted, and
    // a child that could not take new props was skipped instead of restored. Every propsJson writer has to use the
    // same function as the comparison; one that does not is the bug, whatever the values are.
    const source = await readFile(path.join(process.cwd(), "src", "runtime", "client-source", "part-render.ts"), "utf8");
    expect(source).not.toContain("propsJson: JSON.stringify(");
    expect(source).toContain("propsJson: stableChildJson(");
});
});
