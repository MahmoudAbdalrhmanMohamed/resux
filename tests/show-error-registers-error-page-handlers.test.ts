import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The markup the error page swaps in is new DOM. Delegated events are registered from what is in the document, so
// without re-registering after the swap the error page's own controls are inert - its "Try again" button does nothing,
// which is the state the reader is left in when the page they were on failed.
//
// The event is pointerdown rather than click on purpose: the page that was on screen already registered click, so a
// click on the error page could be answered by that earlier registration and would prove nothing about the swap.

async function fixture(prefix: string, errorHtml: string) {
  const tempDir = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  await writeClientRuntimeModule(runtimeFile);
  // A real module file: the runtime loads a scope's component by importing the URL in the payload.
  const moduleFile = path.join(tempDir, "m1.mjs");
  await writeFile(
    moduleFile,
    [
      "const component = {",
      "  createScope: async (serialized) => ({ id: serialized.id }),",
      "  run: (record) => { globalThis.__runs.push(record.id); return []; },",
      "  serialize: () => ({ props: {}, state: {} })",
      "};",
      "export default component;",
      "",
    ].join("\n"),
  );
  const moduleUrl = pathToFileURL(moduleFile).href;
  const window = new Window({ url: "http://localhost/shop" });
  window.document.body.innerHTML = `
    <div id="__resux">
      <button id="old" data-rx-on-click="s1:m1:go">shop</button>
    </div>
  `;
  const runs: string[] = [];
  const scope = (id: string) => ({ id, moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} });
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    __runs: runs,
    fetch: async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/__resux/error")) {
        return new Response(JSON.stringify({
          html: errorHtml,
          head: {},
          statusCode: 500,
          payload: {
            route: { path: "/500", params: {}, query: {} },
            modules: { m1: moduleUrl },
            scopes: { s2: scope("s2") },
            config: { public: {} },
          },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200 });
    },
    __RESUX__: {
      route: { path: "/shop", params: {}, query: {} },
      modules: { m1: moduleUrl },
      scopes: { s1: scope("s1") },
      config: { public: {} },
    },
    __RESUX_INSTALLED__: false,
  });
  const runtime = await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  return { window, runs, runtime };
}

describe("the error page's own controls", () => {
  it("answer after the swap, including an event the previous page never used", async () => {
    const { window, runs, runtime } = await fixture(
      "resux-show-error-handlers",
      `<div id="__resux"><button id="retry" data-rx-on-pointerdown="s2:m1:go">Try again</button></div>`,
    );

    expect(() => runtime.showError({ statusCode: 500, message: "The kiln stopped mid-fire." })).toThrow();
    await waitForCondition(() => Boolean(window.document.getElementById("retry")), 5000);

    const retry = window.document.getElementById("retry");
    expect(retry).not.toBeNull();
    retry?.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));

    await waitForCondition(() => runs.length > 0, 5000);
    expect(runs).toEqual(["s2"]);
  }, 60000);
});
