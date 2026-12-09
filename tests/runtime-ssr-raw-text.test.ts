import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type ComponentDefinition, type TemplateNode } from "resuxjs/runtime";

// A raw-text element reads its content literally: an HTML parser gives a textarea, title, script, style or option
// the characters inside it, not elements. A text binding used to render a <span data-rx-text="..."> there, so the
// element got the span as its text and a form submitted `<span data-rx-text="s0:b0">hello</span>` as the field value.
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

  it("renders an option label as bare text", async () => {
    const result = await render(pageWith("option", [interpolation("note", "b0")]));

    expect(result.html).toBe('<option name="note" data-rx-text-host="s0:b0">hello</option>');
  });

  it("renders style content as bare text", async () => {
    const result = await render(pageWith("style", [interpolation("note", "b0")]));

    expect(result.html).toBe('<style name="note" data-rx-text-host="s0:b0">hello</style>');
  });

  it("escapes the value it writes into the element", async () => {
    const result = await render(pageWith("textarea", [interpolation("note", "b0")], { note: "<b>&</b>" }));

    expect(result.html).toBe('<textarea name="note" data-rx-text-host="s0:b0">&lt;b&gt;&amp;&lt;/b&gt;</textarea>');
  });

  it("keeps the wrapper span for a binding outside a raw-text element", async () => {
    const result = await render(pageWith("p", [interpolation("note", "b0")]));

    expect(result.html).toBe('<p name="note"><span data-rx-text="s0:b0">hello</span></p>');
  });

  // One patch carries one value, so it cannot write back content made of more than one binding. Those keep the
  // wrapper markup until the compiler folds the content into a single binding.
  it("keeps the wrapper span when a raw-text element holds more than one binding", async () => {
    const result = await render(pageWith("textarea", [interpolation("note", "b0"), text(" and "), interpolation("note", "b1")]));

    expect(result.html).toBe('<textarea name="note"><span data-rx-text="s0:b0">hello</span> and <span data-rx-text="s0:b1">hello</span></textarea>');
  });
});
