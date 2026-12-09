import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition, type TemplateNode } from "resuxjs/runtime";

// Content a textarea, title, option or noscript reads as text: a span is not an element there, so a text binding
// used to land in the page as wrapper markup and a form submitted `<span data-rx-text="s0:b0">hello</span>` as the
// field value.
function pageWith(tag: string, children: TemplateNode[], state: Record<string, unknown> = { note: "hello" }): ComponentDefinition {
  return defineComponent({
    id: `m-raw-text-${tag}`,
    name: `RawText${tag}`,
    file: `RawText${tag}.vue`,
    handlers: [],
    async script() {
      return state;
    },
    template: [{
      type: "element",
      tag,
      attrs: [{ kind: "static", name: "name", value: "note" }],
      events: [],
      children,
    }],
  });
}

const interpolation = (expression: string, bindingId: string): TemplateNode => ({ type: "interpolation", expression, bindingId });
const text = (value: string): TemplateNode => ({ type: "text", value });

const render = (page: ComponentDefinition) => renderApp({
  page,
  route: { path: "/", params: {}, query: {} },
});

describe("raw-text element content", () => {
  it("renders a textarea value on the element instead of a wrapper span", async () => {
    const result = await render(pageWith("textarea", [interpolation("note", "b0")]));

    expect(result.html).toBe('<textarea name="note" data-rx-text-host="s0:b0">hello</textarea>');
  });

  // A formatter puts the binding on its own line. The padding around it is template formatting, not part of the
  // value, so the element must not carry it.
  it("drops whitespace-only padding around the single binding", async () => {
    const result = await render(pageWith("textarea", [text("\n    "), interpolation("note", "b0"), text("\n  ")]));

    expect(result.html).toBe('<textarea name="note" data-rx-text-host="s0:b0">hello</textarea>');
  });

  it("renders an option label as bare text", async () => {
    const result = await render(pageWith("option", [interpolation("note", "b0")]));

    expect(result.html).toBe('<option name="note" data-rx-text-host="s0:b0">hello</option>');
  });

  it("drops the padding a formatter leaves inside a title", async () => {
    const result = await render(pageWith("title", [text("\n  "), interpolation("note", "b0"), text("\n")]));

    expect(result.html).toBe('<title name="note" data-rx-text-host="s0:b0">hello</title>');
  });

  it("renders noscript content as bare text", async () => {
    const result = await render(pageWith("noscript", [interpolation("note", "b0")]));

    expect(result.html).toBe('<noscript name="note" data-rx-text-host="s0:b0">hello</noscript>');
  });

  it("escapes a value that carries markup, including a closing tag", async () => {
    const result = await render(pageWith("textarea", [interpolation("note", "b0")], { note: '</textarea><script>alert("x")</script> & <b>' }));

    expect(result.html).toBe('<textarea name="note" data-rx-text-host="s0:b0">&lt;/textarea&gt;&lt;script&gt;alert("x")&lt;/script&gt; &amp; &lt;b&gt;</textarea>');
  });

  it("keeps the wrapper span for a binding outside a raw-text element", async () => {
    const result = await render(pageWith("p", [interpolation("note", "b0")]));

    expect(result.html).toBe('<p name="note"><span data-rx-text="s0:b0">hello</span></p>');
  });

  // script and style need a closing-sequence escaper of their own, so they are unsupported until the compiler folds
  // the content into one binding. They keep the wrapper markup they have today.
  it("leaves script content alone", async () => {
    const result = await render(pageWith("script", [interpolation("note", "b0")]));

    expect(result.html).toBe('<script name="note"><span data-rx-text="s0:b0">hello</span></script>');
  });

  // One patch carries one value, so it cannot write back content made of more than one binding.
  it("keeps the wrapper span when a raw-text element holds more than one binding", async () => {
    const result = await render(pageWith("textarea", [interpolation("note", "b0"), text(" and "), interpolation("note", "b1")]));

    expect(result.html).toBe('<textarea name="note"><span data-rx-text="s0:b0">hello</span> and <span data-rx-text="s0:b1">hello</span></textarea>');
  });
});
