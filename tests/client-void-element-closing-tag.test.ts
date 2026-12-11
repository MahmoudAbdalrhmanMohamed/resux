import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A void element has no closing tag. The browser's HTML parser turns a stray </br> into another <br>, so a client
// render that emits one produces two elements: a second image fetch, a second input with the same name, an extra rule
// in the layout. The server omits the closing tag (VOID_ELEMENTS in src/runtime/index.ts); the client renderer has to
// as well.

describe("client render of a void element", () => {
  it("emits one element for each void tag and a closing tag for the rest", async () => {
    const results = await runClientEngineProbe(`
      const voidTags = ["br", "img", "hr", "input", "source", "wbr"];
      for (const tag of voidTags) {
        const html = renderNode({ type: "element", tag: tag, attrs: [{ kind: "static", name: "id", value: "x" }], events: [], children: [] }, {}, {}, undefined, "s0", "m0");
        t(tag + " has no closing tag", html === "<" + tag + ' id="x">', tag + " -> " + html);
      }
      const spanHtml = renderNode({ type: "element", tag: "span", attrs: [{ kind: "static", name: "id", value: "y" }], events: [], children: [{ type: "text", value: "hi" }] }, {}, {}, undefined, "s0", "m0");
      t("span still closes", spanHtml === '<span id="y">hi</span>', spanHtml);
    `);
    expectAllPass(results);
    expect(results.length).toBe(7);
  });
});
