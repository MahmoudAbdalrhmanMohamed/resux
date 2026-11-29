import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

const el = (tag: string): TemplateNode => ({ type: "element", tag, attrs: [], events: [], children: [{ type: "text", value: "x" }] });
const attr = (name: string, value: string) => ({ kind: "static" as const, name, value });
let counter = 0;

async function render(template: TemplateNode[], attrs: any[], extra: Record<string, unknown> = {}) {
  const id = `mw${++counter}`;
  const child = defineComponent({ id, name: "Multi", file: "Multi.vue", handlers: [], template, async script() { return {}; }, ...extra });
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [], async script() { return {}; },
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Multi", attrs, events: [], children: [] }] }],
  });
  return renderAppAsync({ page, components: { Multi: child }, modules: { [id]: `/${id}.mjs`, p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
}

describe("multi-root component receiving attributes", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());
  const messages = () => warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("more than one root"));

  it("warns once, naming the component, when attributes are dropped", async () => {
    const multi = [el("div"), el("div")];
    await render(multi, [attr("class", "p")]);
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toContain("<Multi>");
  });

  it("does not warn for a single root, inheritAttrs false, or no attributes", async () => {
    await render([el("div")], [attr("class", "p")]);
    await render([el("div"), el("div")], [attr("class", "p")], { inheritAttrs: false });
    await render([el("div"), el("div")], []);
    expect(messages()).toHaveLength(0);
  });

  it("does not warn when only the parent's scoped-style marker would be applied", async () => {
    const page = defineComponent({
      id: "p2", name: "Page", file: "Page.vue", handlers: [], styleScopeId: "data-v-abc", async script() { return {}; },
      template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "element", tag: "Multi", attrs: [], events: [], children: [] }] }],
    });
    const child = defineComponent({ id: "mw-s", name: "Multi", file: "Multi.vue", handlers: [], template: [el("div"), el("div")], async script() { return {}; } });
    await renderAppAsync({ page, components: { Multi: child }, modules: { "mw-s": "/a.mjs", p2: "/p2.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
    expect(messages()).toHaveLength(0);
  });
});
