import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The browser runtime is a second hand-written copy of rules the server also implements. These probes run the client's
// own code on the same input the server renderer gets and require the same result, so a fix applied to one copy and
// not the other fails here rather than in a browser.

async function serverHtml(nodes: TemplateNode[], script: () => Promise<Record<string, unknown>> = async () => ({})) {
  const page = defineComponent({
    id: "p1",
    name: "ParityPage",
    file: "ParityPage.vue",
    handlers: [],
    template: nodes,
    script,
  });
  const result = await renderApp({ page, components: {}, modules: { p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
  return result.html;
}

function textNodes(value: string): TemplateNode[] {
  return [{ type: "element", tag: "p", attrs: [], events: [], children: [{ type: "interpolation", expression: "value", bindingId: "b0" }] }] as TemplateNode[];
}

function escapeCase(value: string) {
  return {
    server: textNodes(value),
    script: async () => ({ value }),
  };
}

describe("client and server agree on how a value becomes text", () => {
  const cases = ["a & b", "<script>alert(1)</script>", 'quote " and \' apostrophe', "plain"];

  it("escapes the same characters the same way", async () => {
    const serverTexts: string[] = [];
    for (const value of cases) {
      const { server, script } = escapeCase(value);
      const html = await serverHtml(server, script);
      // The escaped markup itself, not the decoded text: two renderers that escape differently still decode to the
      // same text, so textContent would pass on a client that escapes nothing.
      serverTexts.push(html.slice(html.indexOf(">", html.indexOf("<span")) + 1, html.indexOf("</span>")));
    }
    // The probe body is evaluated as source, so the values travel as an encoded string rather than as a literal with
    // escapes in it.
    const encodedCases = encodeURIComponent(JSON.stringify(cases));
    const results = await runClientEngineProbe(`
      const cases = JSON.parse(decodeURIComponent("${encodedCases}"));
      for (const value of cases) {
        const html = renderNode({ type: "interpolation", expression: "value", bindingId: "b0" }, { value }, {}, undefined, "s0", "m0");
        t("client markup for " + JSON.stringify(value), true, html.slice(html.indexOf(">") + 1, html.indexOf("</span>")));
      }
    `);
    expect(results.map((r) => r.detail)).toEqual(serverTexts);
  });

  it("treats the same strings as a false boolean attribute", async () => {
    const values = ["False", " false ", "FALSE", "true"];
    const serverAttrs: string[] = [];
    for (const value of values) {
      const html = await serverHtml([
        // A dynamic binding, because the boolean rule applies to a bound value; a static attribute is written as it is.
        { type: "element", tag: "input", attrs: [{ kind: "dynamic", name: "hidden", value: "hidden", bindingId: "b2" }], events: [], children: [] },
      ] as TemplateNode[], async () => ({ hidden: value }));
      serverAttrs.push(/hidden/.test(html) ? "present" : "absent");
    }
    const encodedValues = encodeURIComponent(JSON.stringify(values));
    const results = await runClientEngineProbe(`
      const values = JSON.parse(decodeURIComponent("${encodedValues}"));
      for (const value of values) {
        const host = document.createElement("div");
        host.innerHTML = '<input data-rx-attr-b1="s0:b1" hidden>';
        document.body.appendChild(host);
        applyPatches("s0", [{ type: "attr", id: "b1", attr: "hidden", value: value }]);
        const element = document.querySelector('[data-rx-attr-b1="s0:b1"]');
        t("client hidden for " + JSON.stringify(value), true, element.hasAttribute("hidden") ? "present" : "absent");
        host.remove();
      }
    `);
    expect(results.map((r) => r.detail)).toEqual(serverAttrs);
  });
});

describe("client and server agree on the markup a node produces", () => {
  const cases: Array<{ label: string; nodes: TemplateNode[]; values: Record<string, unknown> }> = [
    {
      label: "a void element takes no closing tag",
      nodes: [{ type: "element", tag: "br", attrs: [{ kind: "static", name: "class", value: "b" }], events: [], children: [] }] as TemplateNode[],
      values: {},
    },
    {
      label: "a select marks the option its bound value names",
      nodes: [
        {
          type: "element",
          tag: "select",
          attrs: [{ kind: "dynamic", name: "value", value: "picked", bindingId: "b1" }],
          events: [],
          children: [
            { type: "element", tag: "option", attrs: [{ kind: "static", name: "value", value: "a" }], events: [], children: [{ type: "text", value: "A" }] },
            { type: "element", tag: "option", attrs: [{ kind: "static", name: "value", value: "b" }], events: [], children: [{ type: "text", value: "B" }] },
          ],
        },
      ] as TemplateNode[],
      values: { picked: "b" },
    },
    {
      label: "a binding inside a raw-text element stays text",
      nodes: [
        {
          type: "element",
          tag: "textarea",
          attrs: [{ kind: "static", name: "id", value: "note" }],
          events: [],
          children: [{ type: "interpolation", expression: "note", bindingId: "b2" }],
        },
      ] as TemplateNode[],
      values: { note: "hello" },
    },
  ];

  it("produces the same markup for the same node", async () => {
    const serverMarkup: string[] = [];
    for (const testCase of cases) {
      const html = await serverHtml(testCase.nodes, async () => testCase.values);
      serverMarkup.push(html.trim());
    }
    const encoded = encodeURIComponent(JSON.stringify(cases.map((c) => ({ nodes: c.nodes, values: c.values }))));
    const results = await runClientEngineProbe(`
      const cases = JSON.parse(decodeURIComponent("${encoded}"));
      for (const testCase of cases) {
        const html = testCase.nodes.map((node) => renderNode(node, testCase.values, {}, undefined, "s0", "m0")).join("");
        t("client markup", true, html);
      }
    `);
    expect(results.map((r) => r.detail)).toEqual(serverMarkup);
  });
});
