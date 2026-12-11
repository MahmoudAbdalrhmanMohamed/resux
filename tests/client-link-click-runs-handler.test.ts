import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import {
  createClientRuntimeFixture,
  installClientRuntimeFixture,
  nextRuntimeImportQuery,
  resetClientRuntimeFixture,
  waitForCondition,
} from "./helpers/runtime-fixtures.js";

// A ResuxLink (or any <a>) with a click handler used to be navigated by the router before the
// handler ran, so the handler never ran at all unless the author wrote .prevent, which then turned
// the router off. docs/guide/components.md promises the handler runs; the handler's .prevent is what
// cancels the navigation.
describe("a link with a click handler", () => {
  it("runs the handler before the router takes the click", async () => {
    const { runtimeUrl, handlerUrl } = await createClientRuntimeFixture(
      "resux-link-click-handler",
      (runtimeUrl) => `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const template = [
  { type: "element", tag: "a", attrs: [
    { kind: "static", name: "id", value: "link" },
    { kind: "static", name: "href", value: "/next" }
  ], events: [{ name: "click", handler: "onClick" }], children: [{ type: "text", value: "Next" }] }
];
async function script(ctx) {
  function onClick(event) {
    globalThis.__RX_LINK_HANDLER_RAN__ = true;
    event.preventDefault();
  }
  return { onClick };
}
export default createClientComponent({ id: "m0", name: "LinkPage", file: "LinkPage.vue", script, template, handlers: ["onClick"] });
`,
    );
    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `
      <div id="__resux">
        <a id="link" href="/next" data-rx-on-click="s0:m0:onClick">Next</a>
      </div>
    `;
    installClientRuntimeFixture(window, {}, handlerUrl);
    (globalThis as any).__RX_LINK_HANDLER_RAN__ = false;
    try {
      await import(`${runtimeUrl}?test=${nextRuntimeImportQuery()}`);
      const link = window.document.getElementById("link")!;
      link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0, cancelable: true }));
      await waitForCondition(() => (globalThis as any).__RX_LINK_HANDLER_RAN__ === true);
      expect((globalThis as any).__RX_LINK_HANDLER_RAN__).toBe(true);
    } finally {
      delete (globalThis as any).__RX_LINK_HANDLER_RAN__;
      resetClientRuntimeFixture();
    }
  });
});
