import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

const template: TemplateNode[] = [{ type: "element", tag: "p", attrs: [], events: [], children: [{ type: "text", value: "x" }] }];

async function render(make: (ctx: any) => Record<string, unknown>) {
  const page = defineComponent({ id: "p1", name: "Page", file: "Page.vue", handlers: [], template, async script(ctx) { return make(ctx); } });
  return renderAppAsync({ page, components: {}, modules: { p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
}

describe("useState and useAsyncData reject collections that serialize as {}", () => {
  it("throws for a Map in useState and names the key and path", async () => {
    await expect(render((ctx) => ({ v: ctx.useState("users", () => new Map([["a", 1]])) }))).rejects.toThrow(/useState\("users"\) must be JSON serializable: it holds a Map at \$/);
  });

  it("throws for a Set, WeakMap and WeakSet", async () => {
    await expect(render((ctx) => ({ v: ctx.useState("s", () => new Set([1])) }))).rejects.toThrow(/Set at \$/);
    await expect(render((ctx) => ({ v: ctx.useState("w", () => new WeakMap()) }))).rejects.toThrow(/WeakMap at \$/);
    await expect(render((ctx) => ({ v: ctx.useState("w", () => new WeakSet()) }))).rejects.toThrow(/WeakSet at \$/);
  });

  it("finds a nested collection and reports its path", async () => {
    await expect(render((ctx) => ({ v: ctx.useState("n", () => ({ list: [{ tags: new Set(["a"]) }] })) }))).rejects.toThrow(/Set at \$\.list\[0\]\.tags/);
  });

  it("throws for a collection assigned to state after setup, when the payload is built", async () => {
    await expect(render((ctx) => { const v = ctx.useState("late", () => ({ a: 1 })); v.value = { a: new Map() }; return { v }; })).rejects.toThrow(/Map at \$\.a/);
  });

  it("reports a Map returned from useAsyncData as the resource error, like a function would", async () => {
    let message = "";
    let data: unknown = "unset";
    await render((ctx) => ({ d: ctx.useAsyncData("rows", async () => new Map([["a", 1]])).then((r: any) => { message = String(r.error.value?.message ?? r.error.value); data = r.data.value; return r; }) }));
    expect(message).toMatch(/useAsyncData\("rows"\) must be JSON serializable: it holds a Map at \$/);
    expect(data).toBeUndefined();
  });

  it("still accepts plain objects, arrays, dates and cyclic-free nested data", async () => {
    const result = await render((ctx) => ({ v: ctx.useState("ok", () => ({ a: [1, { b: "c" }], d: new Date(0), n: null })) }));
    expect(result.html).toContain("x");
  });

  it("finds a collection inside the result of toJSON", async () => {
    await expect(render((ctx) => ({ v: ctx.useState("tj", () => ({ toJSON: () => ({ tags: new Set(["a"]) }) })) }))).rejects.toThrow(/Set at \$\.tags/);
  });

  it("finds a Map from another realm and leaves an ordinary empty object alone", async () => {
    const foreign = vm.runInNewContext("new Map([['a', 1]])");
    await expect(render((ctx) => ({ v: ctx.useState("x", () => ({ m: foreign })) }))).rejects.toThrow(/Map at \$\.m/);
    const ok = await render((ctx) => ({ v: ctx.useState("e", () => ({ m: {} })) }));
    expect(ok.html).toContain("x");
  });

  it("keeps the plain labelled error for a throwing getter and a cycle", async () => {
    await expect(render((ctx) => ({ v: ctx.useState("g", () => ({ get a() { throw new Error("boom"); } })) }))).rejects.toThrow('useState("g") must be JSON serializable.');
    await expect(render((ctx) => { const o: any = {}; o.self = o; return { v: ctx.useState("c", () => o) }; })).rejects.toThrow('useState("c") must be JSON serializable.');
  });
});
