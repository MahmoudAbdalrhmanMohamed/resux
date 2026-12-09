import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition, type TemplateNode } from "resuxjs/runtime";

// A resume marker is a data attribute on an element, so it belongs in the page as markup and nowhere else. It used to
// reach a plain page as visible text: a text binding inside a textarea, title, option or noscript rendered a wrapper
// span, the element read that markup as its text, and the reader saw `<span data-rx-text="s0:b1">hello</span>` on the
// page. The binding now sits on the element itself. Nothing guarded that, so this does.
const interpolation = (expression: string, bindingId: string): TemplateNode => ({ type: "interpolation", expression, bindingId });

const page = (): ComponentDefinition => defineComponent({
  id: "m-visible-marker",
  name: "VisibleMarker",
  file: "VisibleMarker.vue",
  handlers: [],
  async script() {
    return { note: "hello" };
  },
  template: [
    {
      type: "element",
      tag: "p",
      attrs: [],
      events: [],
      children: [interpolation("note", "b0")],
    },
    {
      type: "element",
      tag: "textarea",
      attrs: [{ kind: "static", name: "name", value: "note" }],
      events: [],
      children: [interpolation("note", "b1")],
    },
  ],
});

const render = () => renderApp({
  page: page(),
  route: { path: "/", params: {}, query: {} },
});

const documentOf = (html: string) => {
  const window = new Window();
  window.document.body.innerHTML = html;
  return window.document;
};

describe("resume markers stay out of the visible text", () => {
  it("keeps the marker attribute on the element that carries the binding", async () => {
    const { html } = await render();

    expect(html).toContain('data-rx-text="s0:b0"');
    expect(html).toContain('data-rx-text-host="s0:b1"');
  });

  // The element a reader sees as text must hold the value and nothing else. A wrapper span there is what put the
  // marker name on the page in the first place.
  it("keeps a raw-text element's content free of marker markup", async () => {
    const { html } = await render();
    const textarea = documentOf(html).querySelector("textarea");

    expect(textarea?.innerHTML).toBe("hello");
    expect(html).not.toMatch(/<(textarea|title|option|noscript|xmp|iframe|noembed|noframes|plaintext)\b[^>]*>[\s\S]*?data-rx-text=/);
  });

  it("never renders a marker span as escaped text", async () => {
    const { html } = await render();

    expect(html).not.toContain("&lt;span data-rx-text");
  });

  it("leaves no marker name in the text a reader sees", async () => {
    const { html } = await render();
    const body = documentOf(html).body;

    expect(body.textContent).not.toContain("data-rx-text");
    expect(body.textContent).toContain("hello");
  });
});
