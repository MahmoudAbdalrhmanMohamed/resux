import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition, type TemplateNode } from "resuxjs/runtime";

// A resume marker is a data attribute on an element, so it belongs in the page as markup and nowhere else. It used to
// reach a plain page as visible text: a text binding inside a textarea, title, option or noscript rendered a wrapper
// span, the element read that markup as its text, and the reader saw `<span data-rx-text="s0:b1">hello</span>` on the
// page. The raw-text content is folded into one binding now, so the binding sits on the element itself. Nothing
// guarded that, so this does.
//
// The reader-visible half of that property cannot be asserted here: happy-dom parses a span inside a textarea as an
// element, so body.textContent reads "hello" while the page is broken, and a check that passes on the broken page is
// no check at all. A textarea's content is RCDATA in a browser, so that assertion belongs in a browser-level test.
const interpolation = (expression: string, bindingId: string): TemplateNode => ({ type: "interpolation", expression, bindingId });

const RAW_TEXT_TAGS = ["textarea", "title", "option", "noscript", "xmp", "iframe", "noembed", "noframes", "plaintext"];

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
  // marker name on the page in the first place. Each element is checked against its own content, so a marker further
  // down the document cannot satisfy or break this.
  it("keeps every raw-text element's content free of marker markup", async () => {
    const { html } = await render();
    const document = documentOf(html);
    const elements = RAW_TEXT_TAGS.flatMap((tag) => Array.from(document.querySelectorAll(tag)));

    expect(elements).toHaveLength(1);
    for (const element of elements) {
      expect(element.innerHTML).toBe("hello");
      expect(element.innerHTML).not.toContain("data-rx-text");
    }
  });

  // This one is not a check on the wrapper span: 1.8.0 emitted a real span element, not an escaped entity. It guards
  // the neighbouring regression, a value that carries markup escaping into the page as visible text.
  it("never renders a marker span as escaped text", async () => {
    const { html } = await render();

    expect(html).not.toContain("&lt;span data-rx-text");
  });
});
