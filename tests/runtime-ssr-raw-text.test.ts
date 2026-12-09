import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition, type TemplateNode } from "resuxjs/runtime";

// Raw-text elements (textarea, title, script, style, option) take their content as text: an HTML parser reads
// anything inside them literally. A text binding used to be rendered as a <span data-rx-text="...">, so the element
// got the span as its text. A textarea submitted `<span data-rx-text="s0:b0">hello</span>` as the field value.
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

  it("keeps static text around a binding and carries it for the patch", async () => {
    const result = await render(pageWith("title", [text("Draft: "), interpolation("note", "b0")]));

    expect(result.html).toBe('<title name="note" data-rx-text-host="s0:b0" data-rx-text-before="Draft: ">Draft: hello</title>');
  });

  it("renders style and script content as bare text", async () => {
    const style = await render(pageWith("style", [text(".a{color:"), interpolation("note", "b0"), text("}")]));
    const script = await render(pageWith("script", [text('const a="'), interpolation("note", "b0"), text('";')]));

    expect(style.html).toBe('<style name="note" data-rx-text-host="s0:b0" data-rx-text-before=".a{color:" data-rx-text-after="}">.a{color:hello}</style>');
    expect(script.html).toBe('<script name="note" data-rx-text-host="s0:b0" data-rx-text-before="const a=&quot;" data-rx-text-after="&quot;;">const a="hello";</script>');
  });

  it("renders an option label as bare text", async () => {
    const result = await render(pageWith("option", [interpolation("note", "b0")]));

    expect(result.html).toBe('<option name="note" data-rx-text-host="s0:b0">hello</option>');
  });

  it("keeps the wrapper span for a binding outside a raw-text element", async () => {
    const result = await render(pageWith("p", [interpolation("note", "b0")]));

    expect(result.html).toBe('<p name="note"><span data-rx-text="s0:b0">hello</span></p>');
  });

  it("leaves a raw-text element with two bindings as bare text", async () => {
    const result = await render(pageWith("textarea", [interpolation("note", "b0"), text(" and "), interpolation("note", "b1")]));

    expect(result.html).toBe('<textarea name="note">hello and hello</textarea>');
  });
});
