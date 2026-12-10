import { afterEach, describe, expect, it, vi } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { defineComponent, renderApp, stringifyValue, unref } from "resuxjs/runtime";
import type { ElementTemplateNode, TemplateNode } from "resuxjs/runtime";

// Content of a raw-text element is text to the HTML parser, so a span cannot carry a text binding inside it. The
// compiler folds the whole content into one interpolation, which the runtime writes into the element and one patch
// updates, whatever mix of static text and bindings the template had.
const source = (template: string) => `<script setup lang="ts">
const note = ref('hello')
const suffix = ref('!')
</script>
<template>${template}</template>
`;

const compile = (template: string) => compileVueSource(source(template), { file: "Fold.vue", id: "m-fold", name: "Fold" });

function element(nodes: TemplateNode[], tag: string): ElementTemplateNode | undefined {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    if (node.tag.toLowerCase() === tag) return node;
    const found = element(node.children, tag);
    if (found) return found;
  }
  return undefined;
}

const childrenOf = (template: string, tag: string) => element(compile(template).template, tag)?.children ?? [];

function folded(template: string, tag: string) {
  const compiled = compile(template);
  const children = element(compiled.template, tag)?.children ?? [];
  expect(children).toHaveLength(1);
  const binding = children[0];
  if (binding.type !== "interpolation") throw new Error("expected the folded content to be one interpolation");
  const registered = (compiled.expressions ?? []).find((entry) => entry.id === binding.expression);
  if (!registered) throw new Error("expected the folded expression to be registered");
  return registered;
}

describe("raw-text content folding", () => {
  it("folds two bindings into one", () => {
    const registered = folded("<textarea>{{ note }}{{ suffix }}</textarea>", "textarea");

    expect(registered.transformed).toContain("note");
    expect(registered.transformed).toContain("suffix");
    expect(registered.transformed).toContain("+");
    expect(registered.locals).toEqual(expect.arrayContaining(["note", "suffix"]));
  });

  it("folds static text around a binding", () => {
    const registered = folded("<textarea>Note: {{ note }}!</textarea>", "textarea");

    expect(registered.transformed).toContain('"Note: "');
    expect(registered.transformed).toContain('"!"');
    expect(registered.locals).toEqual(expect.arrayContaining(["note"]));
  });

  it("stringifies each part the way the runtime does, so an absent value is empty in both paths", () => {
    const registered = folded("<textarea>Notes: {{ maybe }}</textarea>", "textarea");

    expect(registered.transformed).toContain("__rx_text(");
    const single = compile("<textarea>{{ maybe }}</textarea>").expressions?.[0];
    expect(single?.transformed ?? "").not.toContain("__rx_text(");
  });

  it("keeps the parts in template order", () => {
    const registered = folded("<textarea>a{{ note }}b{{ suffix }}c</textarea>", "textarea");

    const code = registered.transformed;
    expect(code.indexOf('"a"')).toBeLessThan(code.indexOf('"b"'));
    expect(code.indexOf('"b"')).toBeLessThan(code.indexOf('"c"'));
  });

  it.each(["textarea", "title", "option", "noscript", "xmp", "iframe", "noembed", "noframes", "plaintext"])(
    "folds a mix of text and bindings inside %s",
    (tag) => {
      const registered = folded(`<${tag}>Note: {{ note }} and {{ suffix }}</${tag}>`, tag);

      expect(registered.transformed).toContain('"Note: "');
      expect(registered.locals).toEqual(expect.arrayContaining(["note", "suffix"]));
    },
  );

  it("drops whitespace-only template padding from the value", () => {
    const registered = folded("<textarea>\n  {{ note }}\n  {{ suffix }}\n</textarea>", "textarea");

    expect(registered.transformed).not.toContain('"\\n"');
    expect(registered.locals).toEqual(expect.arrayContaining(["note", "suffix"]));
  });

  it("leaves a single binding alone", () => {
    const children = childrenOf("<textarea>{{ note }}</textarea>", "textarea");

    expect(children).toHaveLength(1);
    expect(children[0].type).toBe("interpolation");
  });

  it("leaves padding around a single binding for the runtime to drop", () => {
    const children = childrenOf("<textarea>\n  {{ note }}\n</textarea>", "textarea");

    expect(children).toHaveLength(3);
  });

  it("folds markup-looking text inside a textarea, because the parser already read it as text", () => {
    const children = childrenOf("<textarea><b>{{ note }}</b></textarea>", "textarea");

    expect(children).toHaveLength(1);
    expect(children[0].type).toBe("interpolation");
  });

  it("does not fold content outside a raw-text element", () => {
    const children = childrenOf("<p>{{ note }} and {{ suffix }}</p>", "p");

    expect(children).toHaveLength(3);
  });

  it("leaves script and style content as literal text, so a binding there never folds", () => {
    // The parser hands script and style content over as one text node, so an interpolation inside them never
    // becomes a binding at all. That is why neither needs a closing-sequence escaper.
    for (const tag of ["script", "style"]) {
      const children = childrenOf(`<${tag}>{{ note }}{{ suffix }}</${tag}>`, tag);

      expect(children).toEqual([{ type: "text", value: "{{ note }}{{ suffix }}" }]);
    }
  });
});

describe("script and style bindings warn at build time", () => {
  const warnings = (template: string) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    compile(template);
    const texts = warn.mock.calls.map((call) => String(call[0])).filter((text) => text.includes("is not supported"));
    warn.mockRestore();
    return texts;
  };

  afterEach(() => vi.restoreAllMocks());

  it("warns for an interpolation inside script and names the route that works", () => {
    const found = warnings("<script>{{ note }}</script>");

    expect(found).toHaveLength(1);
    expect(found[0]).toContain("<script>");
    expect(found[0]).toContain("useHead");
    expect(found[0]).toContain('If you meant a literal "{{", ignore this warning');
    expect(found[0]).toContain("Fold.vue");
  });

  it("warns for an interpolation inside style", () => {
    expect(warnings("<style>.a{color:{{ note }}}</style>")[0]).toContain("<style>");
  });

  it("stays quiet for a static script and for the raw-text tags that do bind", () => {
    expect(warnings('<script type="application/ld+json">{"a":1}</script>')).toEqual([]);
    expect(warnings("<textarea>{{ note }}</textarea>")).toEqual([]);
  });
});

// The fold calls the renderer's stringifyValue, and the client bundle carries its own copy of that function, so the
// two paths and the two copies have to render a value the same way, byte for byte. If this stops passing, one of the
// copies moved, and the failure nobody would notice is a form submitting the wrong string.
describe("the fold and the single-binding path render the same text", () => {
  const values: Array<[string, unknown]> = [
    ["undefined", undefined],
    ["null", null],
    ["an empty string", ""],
    ["markup", 'a & <b> "q"'],
    ["zero", 0],
    ["false", false],
    ["an array", [1, 2]],
    ["an object", { a: 1 }],
  ];

  const singleBindingText = async (value: unknown): Promise<string> => {
    const page = defineComponent({
      id: "m-eq-single",
      name: "EqSingle",
      file: "EqSingle.vue",
      handlers: [],
      async script() {
        return { v: value };
      },
      template: [{
        type: "element",
        tag: "textarea",
        attrs: [],
        events: [],
        children: [{ type: "interpolation", expression: "v", bindingId: "b0" }],
      }],
    });
    const result = await renderApp({ page, route: { path: "/", params: {}, query: {} } as never });
    // The renderer escapes the host text on the way out; compare the text the two paths produce, not the escaping.
    return result.html
      .replace(/^<textarea[^>]*>/, "")
      .replace(/<\/textarea>$/, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
  };

  it.each(values)("renders %s the same in both shapes", async (_label, value) => {
    const folded = compile("<textarea>a{{ v }}</textarea>").expressions?.find((entry) => entry.foldedRawText)?.transformed ?? "";
    // The expression closure runs inside the component setup, which supplies `unref` from the runtime context; a bare
    // read of an unclassified local goes through it, so the harness supplies the same function.
    const foldedText = new Function("__rx_text", "unref", "v", `return (${folded});`)(stringifyValue, unref, value) as string;

    expect(foldedText).toBe(`a${await singleBindingText(value)}`);
  });
});
