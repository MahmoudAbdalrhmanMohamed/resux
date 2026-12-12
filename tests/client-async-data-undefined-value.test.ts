import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { SCOPE_CLICK_WAIT_MS, nextRuntimeImportQuery, waitForCondition, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

// The server accepts an async-data handler that resolves with undefined: undefined is absent from JSON, not a
// serialisation failure. The client runtime has to agree, or a handler with no return statement reports an
// async-data error the server never reported for the same component.

async function mountUndefinedHandler(): Promise<Window> {
  const tempDir = path.join(os.tmpdir(), `resux-client-async-undefined-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);
  await writeFile(
    handlerFile,
    `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
const __template = [{ type: "interpolation", expression: "label", bindingId: "b0" }];
async function script(ctx) {
  function reveal() {}
  const resource = ctx.useAsyncData("empty", async () => {
    await Promise.resolve();
  });
  void resource.then(() => {
    globalThis.__rxAsyncData = { error: resource.error.value, data: resource.data.value };
  });
  return { label: "ready", reveal };
}
export default createClientComponent({ id: "m0", name: "Empty", file: "Empty.vue", script, template: __template, handlers: ["reveal"] });
`,
    "utf8",
  );

  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `
    <button data-rx-on-click="s0:m0:reveal">Reveal</button>
    <span data-rx-text="s0:b0"></span>
  `;
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: { s0: { id: "s0", moduleId: "m0", state: {}, asyncData: { empty: { value: null, pending: true, error: null } } } },
      modules: { m0: pathToFileURL(handlerFile).href },
    },
    __RESUX_INSTALLED__: false,
    __rxAsyncData: undefined,
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  window.document.querySelector("button")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  await waitForCondition(() => Boolean((globalThis as Record<string, unknown>).__rxAsyncData), SCOPE_CLICK_WAIT_MS);
  return window;
}

describe("client async data with an undefined result", () => {
  it("records no error when the handler resolves with undefined, like the server", async () => {
    await mountUndefinedHandler();
    const settled = (globalThis as Record<string, any>).__rxAsyncData;
    expect(settled.data).toBeUndefined();
    expect(settled.error).toBeNull();
  });
});
