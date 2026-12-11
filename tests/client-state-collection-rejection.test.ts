import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { writeClientRuntimeModule, nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// The server rejects a Map, Set, WeakMap or WeakSet in state and names the path, because JSON.stringify turns each of
// them into {} and the value is silently lost from the payload. The client creates state too, so it has to apply the
// same rule, or a client-created Map resumes as an empty object with no warning at all.

async function mountStatePage(factorySource: string): Promise<{ window: Window; failure: () => unknown }> {
  const tempDir = path.join(os.tmpdir(), `resux-client-collection-${nextRuntimeImportQuery()}`);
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
  try {
    const value = ctx.useState("rows", () => ${factorySource});
    globalThis.__rxStateProbe = { threw: false, value };
  } catch (error) {
    globalThis.__rxStateProbe = { threw: true, message: String(error && error.message ? error.message : error) };
  }
  return { label: "ready", reveal };
}
export default createClientComponent({ id: "m0", name: "Rows", file: "Rows.vue", script, template: __template, handlers: ["reveal"] });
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
      scopes: { s0: { id: "s0", moduleId: "m0", state: {}, asyncData: {} } },
      modules: { m0: pathToFileURL(handlerFile).href },
    },
    __RESUX_INSTALLED__: false,
    __rxStateProbe: undefined,
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  window.document.querySelector("button")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !(globalThis as Record<string, unknown>).__rxStateProbe) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return { window, failure: () => (globalThis as Record<string, any>).__rxStateProbe };
}

describe("client state rejects collections that serialize as {}", () => {
  it("reports a Map created in client state, naming the key and the path", async () => {
    const { failure } = await mountStatePage('new Map([["a", 1]])');
    const probe = failure();
    expect(probe.threw).toBe(true);
    expect(probe.message).toMatch(/useState\("rows"\) must be JSON serializable: it holds a Map at \$/);
  });

  it("still accepts a plain object, an array and a Date", async () => {
    const { failure } = await mountStatePage('({ a: [1, { b: "c" }], d: new Date(0), n: null })');
    const probe = failure();
    expect(probe.threw).toBe(false);
  });
});
