import { describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { defineComponent, getClientRuntimeSource, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

// A TransitionGroup renders the element its `tag` names, so the attributes written on the tag belong on that
// element: an id to target it, a class to style it, data-* for the tests and the analytics. Only the props the
// boundary consumes (name, tag and the transition props themselves) stay off the element. The boundary used to
// drop everything except the transition markers, so the group could not be targeted at all - in the SSR markup or
// in the DOM - and nothing said so.

const listNode = (): TemplateNode => ({
  type: "element", tag: "TransitionGroup", events: [],
  attrs: [
    { kind: "static", name: "tag", value: "ul" },
    { kind: "static", name: "id", value: "list" },
    { kind: "static", name: "class", value: "group" },
    { kind: "static", name: "data-testid", value: "rows" },
    { kind: "dynamic", name: "data-count", value: "count.value", bindingId: "b9" },
    { kind: "static", name: "name", value: "fade" },
  ],
  children: [{
    type: "element", tag: "li", events: [],
    attrs: [{ kind: "dynamic", name: "key", value: "row" }],
    for: { source: "items.value", value: "row", blockId: "b0" },
    children: [{ type: "interpolation", expression: "row", bindingId: "b1" }],
  }],
}) as TemplateNode;

async function render(count = 2) {
  const page = defineComponent({
    id: "p1", name: "Page", file: "Page.vue", handlers: [],
    template: [{ type: "element", tag: "main", attrs: [], events: [], children: [listNode()] }] as TemplateNode[],
    async script(ctx) { return { count: ctx.ref(count), items: ctx.ref(["a", "b"]) }; },
  });
  return renderAppAsync({
    page, components: {}, modules: { p1: "/p1.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
}

describe("a TransitionGroup carries the attributes written on its tag", () => {
  it("server: the rendered element has the id, class and data attributes, and not the props", async () => {
    const { html } = await render();
    const window = new Window({ url: "http://localhost/" });
    try {
      window.document.body.innerHTML = html;
      const group = window.document.querySelector("main > ul");
      expect(group, html).not.toBeNull();
      expect(group?.getAttribute("id")).toBe("list");
      expect(group?.getAttribute("class")).toBe("group");
      expect(group?.getAttribute("data-testid")).toBe("rows");
      expect(group?.getAttribute("data-count")).toBe("2");
      expect(group?.hasAttribute("tag")).toBe(false);
      expect(group?.hasAttribute("name")).toBe(false);
      expect(group?.querySelectorAll("li")).toHaveLength(2);
      expect(html).toContain('data-rx-transition="fade"');
    } finally {
      await window.happyDOM.close();
    }
  });

  it("client: the rendered element has them, and a patch keeps the dynamic one current", async () => {
    const { html, payload } = await render();
    const window = new Window({ url: "http://localhost/" });
    try {
      const source = getClientRuntimeSource()
        .replaceAll("import.meta", "({env:{DEV:false}})")
        .replace(/^export \{[^}]*\};?\s*$/gm, "")
        .replace(/^export (?=(async )?(function|const|let|var|class))/gm, "");
      window.eval(source);
      const results = await window.eval(`(async () => {
        globalThis.__RESUX__ = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(payload))}"));
        document.body.innerHTML = decodeURIComponent("${encodeURIComponent(html)}");
        const node = JSON.parse(decodeURIComponent("${encodeURIComponent(JSON.stringify(listNode()))}"));
        const out = [];
        const t = (name, pass, detail) => out.push({ name, pass: !!pass, detail: String(detail) });
        const group = () => document.querySelector("main > ul");
        t("served element has the id", group() && group().getAttribute("id") === "list", document.body.innerHTML);
        t("served element has the class", group() && group().getAttribute("class") === "group", group() && group().outerHTML);
        const rendered = renderNode(node, { count: 5, items: ["a"] }, {}, "", "s0", "p1");
        t("client render carries the id", rendered.includes('id="list"'), rendered);
        t("client render carries the class", rendered.includes('class="group"'), rendered);
        t("client render marks the dynamic attribute", rendered.includes('data-rx-attr-b9'), rendered);
        t("client render keeps the props off the element", !rendered.includes(' tag="ul"') && !rendered.includes(' name="fade"'), rendered);
        applyPatches("s0", [{ type: "attr", id: "b9", attr: "data-count", value: "5" }]);
        t("patch updates the dynamic attribute", group() && group().getAttribute("data-count") === "5", group() && group().outerHTML);
        return out;
      })()`);
      const failures = (results as { name: string; pass: boolean; detail: string }[]).filter((r) => !r.pass);
      expect(failures.map((f) => `${f.name} :: ${f.detail}`)).toEqual([]);
    } finally {
      await window.happyDOM.close();
    }
  });
});
