import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

const el = (tag: string): TemplateNode => ({ type: "element", tag, attrs: [], events: [], children: [{ type: "text", value: "x" }] });
const attr = (name: string, value: string) => ({ kind: "static" as const, name, value });
const vifInner = { ...el("Inner"), if: { expression: "true", blockId: "b0" } } as TemplateNode;
let counter = 0;

async function render(template: TemplateNode[], attrs: any[], extra: Record<string, unknown> = {}) {
  const id = `cr${++counter}`;
  const inner = defineComponent({ id: `${id}i`, name: "Inner", file: "Inner.vue", handlers: [], template: [el("div")], async script() { return {}; } });
  const outer = defineComponent({ id, name: "Outer", file: "Outer.vue", handlers: [], template, async script() { return {}; }, ...extra });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], async script() { return {}; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Outer", attrs, events: [], children: [] }] }],
  });
  return renderAppAsync({ page, components: { Outer: outer, Inner: inner }, modules: { [id]: `/${id}.mjs`, [`${id}i`]: `/${id}i.mjs`, p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
}

describe("component whose root is another component receiving attributes", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());
  const messages = () => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("another component as its root"));

  it("warns once, naming the component, when attributes are not passed on", async () => {
    await render([vifInner], [attr("class", "p")]);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toContain("<Outer>");
  });

  it("does not warn for a plain element root, a root component that takes them, inheritAttrs false, or no attributes", async () => {
    await render([el("div")], [attr("class", "p")]);
    await render([el("Inner")], [attr("class", "p")], { inheritAttrs: false });
    await render([el("Inner")], [attr("class", "p")]);
    await render([el("Inner")], []);
    expect(messages()).toHaveLength(0);
  });

  it("keeps the output the same when the root component cannot take them", async () => {
    const result = await render([vifInner], [attr("class", "p")]);
    expect(result.html).not.toContain('class="p"');
  });

  it("also warns when the root is a dynamic <component :is>", async () => {
    await render([{ type: "element", tag: "component", attrs: [attr("is", "Inner")], events: [], children: [] }], [attr("class", "p")]);
    expect(messages()).toHaveLength(1);
  });
});
