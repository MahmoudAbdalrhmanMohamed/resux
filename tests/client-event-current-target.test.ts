import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { SCOPE_CLICK_WAIT_MS, nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The delegated dispatcher awaits the scope resume before it runs the handler, and the browser clears
// currentTarget as soon as dispatch returns. A handler that read event.currentTarget therefore saw null.
describe("a delegated handler that reads event.currentTarget", () => {
  it("sees the delegated element after the dispatcher's await", async () => {
    const tempDir = path.join(os.tmpdir(), `resux-current-target-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });
    const runtimeFile = path.join(tempDir, "runtime-client.mjs");
    const handlerFile = path.join(tempDir, "handler.mjs");
    await writeClientRuntimeModule(runtimeFile);
    await writeFile(
      handlerFile,
      `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
export const seen = [];
const __template = [{ type: "interpolation", expression: "label", bindingId: "b0" }];
async function script() {
  async function pick(event) {
    seen.push(String(event.currentTarget && event.currentTarget.getAttribute("data-f")));
    await new Promise((resolve) => setTimeout(resolve, 5));
    seen.push("after-await");
  }
  return { label: "ready", pick };
}
export default createClientComponent({ id: "m0", name: "Pick", file: "Pick.vue", script, template: __template, handlers: ["pick"] });
`,
      "utf8",
    );

    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `
      <button data-rx-on-click="s0:m0:pick" data-f="bowl">pick</button>
      <span data-rx-text="s0:b0"></span>
    `;
    const failures: Array<Record<string, unknown>> = [];
    window.document.addEventListener("resux:handler-error", (event) => {
      failures.push((event as CustomEvent<Record<string, unknown>>).detail);
    });
    Object.assign(globalThis, {
      document: window.document,
      window,
      location: window.location,
      history: window.history,
      __RESUX__: {
        route: { path: "/", params: {}, query: {} },
        scopes: { s0: { id: "s0", moduleId: "m0", state: {}, asyncData: {} } },
        modules: { m0: pathToFileURL(handlerFile).href },
      },
      __RESUX_INSTALLED__: false,
    });

    await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
    // The delegated dispatcher resumes the scope lazily on the click, so nothing has to be awaited here: the wait that
    // used to sit here looked for the rendered text, never found it, and returned after 1500 ms without saying so.
    // The two recorded events below are what prove the handler ran.
    window.document
      .querySelector("button")!
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
    const module = await import(pathToFileURL(handlerFile).href);
    await waitForCondition(() => module.seen.length >= 2, SCOPE_CLICK_WAIT_MS);

    expect(failures).toEqual([]);
    expect(module.seen).toEqual(["bowl", "after-await"]);
  }, 30000);
});
